"""Chat with the REAL support agent as a sample customer, in your terminal.

    python -m scripts.support_chat --brand zyvor            # picks a sample customer with an unshipped order
    python -m scripts.support_chat --brand zyvor --auto     # let the brand auto-send where_is_my_order replies

Type messages like a customer (English or Hinglish). For each one you see the decision, the reply,
the path through the graph, the tools called, and the cost. Ctrl+C to stop.
Needs: Docker stack, sample data, ingested docs, AWS profile.
"""
import argparse

from sqlalchemy import select

from app.agents.runner import get_support_runner
from app.db.models import Brand, Order
from app.db.session import get_sessionmaker

if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--brand", default="zyvor")
    p.add_argument("--phone", default=None)
    p.add_argument("--auto", action="store_true", help="allow auto-send for where_is_my_order and policy_question")
    a = p.parse_args()
    with get_sessionmaker().begin() as s:
        if a.auto:
            b = s.get(Brand, a.brand)
            b.config = {**(b.config or {}), "auto_send_intents": ["where_is_my_order", "policy_question"]}
        phone = a.phone or s.scalar(select(Order.phone).where(Order.brand_id == a.brand,
                                                              Order.fulfillment_status == "UNFULFILLED")
                                    .order_by(Order.ordered_at.desc()))
        orders = s.scalars(select(Order.order_no).where(Order.brand_id == a.brand, Order.phone == phone)).all()
    print(f"You are a {a.brand} customer, phone {phone}, orders {orders}\n")
    runner = get_support_runner()
    while True:
        try:
            text = input("you > ").strip()
        except (KeyboardInterrupt, EOFError):
            break
        if not text:
            continue
        r = runner.handle(brand_id=a.brand, customer_phone=phone, text=text)
        print(f"   decision : {r.decision} ({r.reason})   intent: {(r.intent or {}).get('intent')}")
        print(f"   path     : {' -> '.join(r.trace)}")
        if r.tools:
            print(f"   tools    : {', '.join(t['tool'] + ('' if t['ok'] else '!' + str(t['error'])) for t in r.tools)}")
        if r.sources:
            print(f"   sources  : {', '.join(f'[{x['cite']}] {x['source']}' for x in r.sources)}")
        print(f"   cost     : ${r.cost_usd:.5f}   {r.latency_ms} ms")
        print(f"bot > {r.reply}" if r.reply else f"(not sent, waiting for approval) draft > {r.draft}")
        print()
