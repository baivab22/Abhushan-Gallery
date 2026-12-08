const Orders = require("../modals/orderModal");
const { Product } = require("../modals/product.modal");
const { sendOrderConfirmationToCustomer } = require("../services/emailServices");

// Mark order(s) as scanned and update sales - supports both single and bulk operations
const markOrderAsScanned = async (req, res) => {
  try {

    // Accept both 'orderId' and 'productOrderId' for compatibility
    let orderIds = req.body.productOrderId || req.body.orderId;
    if (!orderIds) {
      return res.status(400).json({
        success: false,
        message: "Order ID is required"
      });
    }
    // Support both array and single value
    if (!Array.isArray(orderIds)) orderIds = [orderIds];
    if (orderIds.length === 0) {
      return res.status(400).json({
        success: false,
        message: "At least one Order ID is required"
      });
    }
    const isBulkOperation = orderIds.length > 1;

    // Find all orders by productOrderId
    const orders = await Orders.find({ productOrderId: { $in: orderIds } })
      .populate('products.productId')
      .populate('userId');

    if (orders.length === 0) {
      return res.status(404).json({
        success: false,
        message: "No orders found"
      });
    }

    // Track results
    const results = {
      successful: [],
      alreadyScanned: [],
      failed: [],
      notifications: []
    };



    // Process each order
    for (const order of orders) {

      console.log(order,"order value")
      try {
        // Check if already scanned
        if (order.isScanned) {
          results.alreadyScanned.push({
            orderId: order.productOrderId,
            message: "Order already scanned"
          });
          continue;
        }
        // Update order as scanned and confirmed
        order.isScanned = true;
        order.scannedAt = new Date();
        order.isConfirmed = true;
        order.confirmedAt = new Date();
        await order.save();

        // Stock is already reduced during order creation; avoid decrementing again on scan.
        for (const item of order.products) {

                console.log(item,"item value")
          if (item.productId) {
            await Product.findByIdAndUpdate(
              item.productId._id,
              {
                $set: {
                  lastSoldAt: new Date()
                }
              }
            );
          }
        }
        // Send confirmation email to customer
        try {
          await sendOrderConfirmationToCustomer(order);
          results.notifications.push({
            orderId: order.productOrderId,
            email: true,
          });
        } catch (emailError) {
          console.error(`Failed to send confirmation email for order ${order.productOrderId}:`, emailError);
          results.notifications.push({
            orderId: order.productOrderId,
            email: false,
            error: emailError.message,
          });
        }

        results.successful.push({
          orderId: order.productOrderId,
          order: order
        });

      } catch (error) {
        console.error(`Error processing order ${order.productOrderId}:`, error);
        results.failed.push({
          orderId: order.productOrderId,
          error: error.message
        });
      }
    }

    // Check for orders that weren't found
    const foundOrderIds = orders.map(o => o.productOrderId);
    const notFoundIds = orderIds.filter(id => !foundOrderIds.includes(id));
    
    if (notFoundIds.length > 0) {
      notFoundIds.forEach(id => {
        results.failed.push({
          orderId: id,
          error: "Order not found"
        });
      });
    }

    // Determine response status and message
    const hasSuccessful = results.successful.length > 0;
    const hasFailures = results.failed.length > 0 || results.alreadyScanned.length > 0;

    let statusCode = 200;
    let message = "";

    if (hasSuccessful && !hasFailures) {
      message = isBulkOperation 
        ? `Successfully scanned ${results.successful.length} order(s)`
        : "Order successfully scanned and marked as sold";
    } else if (hasSuccessful && hasFailures) {
      statusCode = 207; // Multi-Status
      message = `Partially successful: ${results.successful.length} scanned, ${results.failed.length + results.alreadyScanned.length} failed`;
    } else {
      statusCode = 400;
      message = "No orders were successfully scanned";
    }

    res.status(statusCode).json({
      success: hasSuccessful,
      message: message,
      results: {
        successful: results.successful,
        alreadyScanned: results.alreadyScanned,
        failed: results.failed,
        notifications: results.notifications
      },
      summary: {
        total: orderIds.length,
        successful: results.successful.length,
        alreadyScanned: results.alreadyScanned.length,
        failed: results.failed.length
      }
    });

  } catch (error) {
    console.error("Scan error:", error);
    res.status(500).json({
      success: false,
      message: "Internal server error",
      error: error.message
    });
  }
};

// Get scanned orders for display
const getScannedOrders = async (req, res) => {
  try {
    const { page = 1, limit = 10 } = req.query;

    const scannedOrders = await Orders.find({ isScanned: true })
      .populate('products.productId')
      .populate('userId')
      .sort({ scannedAt: -1 })
      .limit(limit * 1)
      .skip((page - 1) * limit);

    const total = await Orders.countDocuments({ isScanned: true });

    res.status(200).json({
      success: true,
      orders: scannedOrders,
      totalPages: Math.ceil(total / limit),
      currentPage: page,
      totalOrders: total
    });

  } catch (error) {
    console.error("Get scanned orders error:", error);
    res.status(500).json({
      success: false,
      message: "Internal server error",
      error: error.message
    });
  }
};

// Get sales analytics data
const getSalesAnalytics = async (req, res) => {
  try {
    const { period = 'monthly' } = req.query;

    // Every order except an explicitly cancelled one counts towards sales.
    // Legacy orders often have no `status` at all, so we must not require it.
    const match = { status: { $ne: 'cancelled' } };

    // `date` is the order date for current orders. Older documents only have
    // `scannedAt`, so use it as a fallback instead of dropping those orders.
    const orderDate = { $ifNull: ['$date', '$scannedAt'] };

    let groupFormat;
    switch (period) {
      case 'daily':
        groupFormat = { year: { $year: orderDate }, month: { $month: orderDate }, day: { $dayOfMonth: orderDate } };
        break;
      case 'weekly':
        groupFormat = { year: { $isoWeekYear: orderDate }, week: { $isoWeek: orderDate } };
        break;
      case 'yearly':
        groupFormat = { year: { $year: orderDate } };
        break;
      default: // monthly
        groupFormat = { year: { $year: orderDate }, month: { $month: orderDate } };
    }

    const salesData = await Orders.aggregate([
      {
        $match: {
          ...match,
          $or: [
            { date: { $type: 'date' } },
            { scannedAt: { $type: 'date' } }
          ]
        }
      },
      {
        $group: {
          _id: groupFormat,
          totalSales: { $sum: { $ifNull: ['$totalAmount', 0] } },
          orderCount: { $sum: 1 },
          totalItems: {
            $sum: {
              $reduce: {
                input: { $ifNull: ['$products', []] },
                initialValue: 0,
                in: { $add: ['$$value', { $ifNull: ['$$this.quantity', 0] }] }
              }
            }
          }
        }
      },
      { $sort: { '_id.year': 1, '_id.month': 1, '_id.day': 1, '_id.week': 1 } }
    ]);

    // Top selling products aggregated from orders (by quantity sold).
    // NOTE: `products.price` stores the line total for that product row, not
    // the per-unit price, so revenue is the plain sum. Multiplying by quantity
    // here would inflate revenue for every multi-quantity order.
    const topProducts = await Orders.aggregate([
      { $match: match },
      { $unwind: '$products' },
      { $match: { 'products.productId': { $ne: null } } },
      {
        $group: {
          _id: '$products.productId',
          totalQuantity: { $sum: { $ifNull: ['$products.quantity', 0] } },
          totalRevenue: { $sum: { $ifNull: ['$products.price', 0] } }
        }
      },
      { $sort: { totalQuantity: -1, totalRevenue: -1 } },
      { $limit: 10 },
      {
        $lookup: {
          from: 'products',
          localField: '_id',
          foreignField: '_id',
          as: 'productDetails'
        }
      },
      {
        $project: {
          _id: 1,
          totalQuantity: 1,
          totalRevenue: 1,
          productDetails: { name: 1 },
          // Convenience field for clients that do not want to dig into
          // productDetails. Stays null when the product was deleted.
          name: { $arrayElemAt: ['$productDetails.name', 0] }
        }
      }
    ]);

    // Full order list for the breakdown table and client-side range filtering.
    // This intentionally includes unscanned orders: the Selling Analysis page
    // reports sales from all placed orders (minus cancellations).
    const orders = await Orders.find(match)
      .populate('products.productId', 'name price')
      .sort({ date: -1, scannedAt: -1, _id: -1 })
      .lean();

    const totalSales = orders.reduce((sum, order) => sum + (Number(order.totalAmount) || 0), 0);
    const totalItems = orders.reduce(
      (sum, order) =>
        sum +
        (Array.isArray(order.products)
          ? order.products.reduce((itemSum, item) => itemSum + (Number(item.quantity) || 0), 0)
          : 0),
      0
    );

    res.status(200).json({
      success: true,
      salesData: orders,
      aggregatedSalesData: salesData,
      topProducts,
      ordersCount: orders.length,
      summary: {
        totalSales,
        totalOrders: orders.length,
        totalItems,
        averageOrderValue: orders.length > 0 ? totalSales / orders.length : 0
      },
      period
    });

  } catch (error) {
    console.error("Sales analytics error:", error);
    res.status(500).json({
      success: false,
      message: "Internal server error",
      error: error.message
    });
  }
};

// Remove order from sales analytics by resetting scan status
const removeSalesRecord = async (req, res) => {
  try {
    const { orderId } = req.params;

    if (!orderId) {
      return res.status(400).json({
        success: false,
        message: "Order ID is required"
      });
    }

    const query = orderId.length === 24
      ? { $or: [{ _id: orderId }, { productOrderId: orderId }] }
      : { productOrderId: orderId };

    const order = await Orders.findOne(query);

    if (!order) {
      return res.status(404).json({
        success: false,
        message: "Order not found"
      });
    }

    if (!order.isScanned) {
      return res.status(400).json({
        success: false,
        message: "Order is not in scanned sales data"
      });
    }

    order.isScanned = false;
    order.scannedAt = null;
    await order.save();

    res.status(200).json({
      success: true,
      message: "Sales data removed successfully",
      orderId: order.productOrderId || order._id
    });
  } catch (error) {
    console.error("Remove sales record error:", error);
    res.status(500).json({
      success: false,
      message: "Internal server error",
      error: error.message
    });
  }
};

module.exports = {
  markOrderAsScanned,
  getScannedOrders,
  getSalesAnalytics,
  removeSalesRecord
};