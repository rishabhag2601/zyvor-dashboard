"""Every tool, and which agent may see which (a "profile").

The support bot (customer channel) gets 5 tools; the admin chat (staff channel) gets 8.
A tool not in the profile doesn't exist for that agent: the model isn't told about it,
and execute() refuses it even if the model guesses its name.
"""
from functools import lru_cache

from app.core.auth import Permission
from app.tools import actions, knowledge, metrics, orders
from app.tools.base import Tool, ToolRegistry

ALL = {t.name: t for t in [
    Tool("my_orders", "List the current customer's recent orders with their shipment status. Takes no phone "
         "number: the customer is already verified.", orders.MyOrdersArgs, orders.my_orders,
         Permission.ORDERS_READ, channels=("customer",)),
    Tool("find_orders", "Find orders by customer phone or name (staff only).", orders.FindOrdersArgs,
         orders.find_orders, Permission.ORDERS_READ, channels=("staff",)),
    Tool("get_order", "Get one order's details, items, payment and shipments by order number.",
         orders.OrderNoArgs, orders.get_order, Permission.ORDERS_READ),
    Tool("track_shipment", "Get the delivery status, courier, AWB and expected delivery date for an order.",
         orders.OrderNoArgs, orders.track_shipment, Permission.ORDERS_READ),
    Tool("search_policies", "Search the brand's policies and FAQs (shipping, returns, refunds, COD, product care). "
         "Answer ONLY from the returned sources and cite them; if answerable is false, don't guess.",
         knowledge.SearchArgs, knowledge.search_policies, Permission.ORDERS_READ),
    Tool("rto_rate", "RTO (return to origin) rate grouped by courier, city or payment type, for orders placed in "
         "the last N days.", metrics.RtoArgs, metrics.rto_rate, Permission.METRICS_READ, channels=("staff",)),
    Tool("orders_summary", "Order count, revenue and cancellations grouped by day or payment status.",
         metrics.OrdersSummaryArgs, metrics.orders_summary, Permission.METRICS_READ, channels=("staff",)),
    Tool("open_ndr", "Shipments currently in NDR (failed delivery attempt), oldest first.", metrics.OpenNdrArgs,
         metrics.open_ndr, Permission.METRICS_READ, channels=("staff",)),
    Tool("request_cancel_order", "Ask the team to cancel ONE order that has not shipped yet. Creates a request a "
         "human approves; it does not cancel anything by itself.", actions.CancelArgs,
         actions.request_cancel_order, Permission.ORDERS_WRITE, writes=True),
]}

PROFILES = {
    "support": ["my_orders", "get_order", "track_shipment", "search_policies", "request_cancel_order"],
    "admin": ["find_orders", "get_order", "track_shipment", "search_policies", "rto_rate", "orders_summary",
              "open_ndr", "request_cancel_order"],
}


@lru_cache
def registry_for(profile: str) -> ToolRegistry:
    return ToolRegistry([ALL[name] for name in PROFILES[profile]])
