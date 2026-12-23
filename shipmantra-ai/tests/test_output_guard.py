"""Step 11: the output guard's code checks, one by one, plus the verifier wiring."""
from types import SimpleNamespace

import pytest

from app.core.auth import TenantContext
from app.guards.output_guard import (OutputGuard, VerifierResult, cited, date_keys, detect_language,
                                     normalize_citations)
from app.guards.pii import PiiVault
from app.llm.types import LLMUnavailable

T = TenantContext(brand_id="zyvor", role="service", user_id=None, auth_type="service")
SRC = [{"cite": 1, "source": "returns.md#refunds"}, {"cite": 2, "source": "shipping.md#delivery-time"}]
EV = ['search_policies: {"ok": true, "data": {"sources": [{"cite": 1, "text": "Refunds are made within 5-7 business days."}]}}',
      'track_shipment: {"ok": true, "data": {"expected_delivery": "2026-12-26T11:00:00", "payment_type": "COD"}}']


def check(draft, *, language="en", sources=SRC, evidence=EV, vault=None, pending=False, gw=None):
    return OutputGuard(gw, use_llm=gw is not None).check(T, draft=draft, evidence=evidence, sources=sources,
                                                         language=language, vault=vault, pending_approvals=pending)


@pytest.mark.parametrize("raw, norm", [("a【3】b", "a[3]b"), ("a【3†source】", "a[3]"), ("a[^2]", "a[2]"),
                                       ("a［4］", "a[4]"), ("a[ 1 ]", "a[1]"), ("no cites", "no cites")])
def test_citation_styles_are_normalised(raw, norm):
    assert normalize_citations(raw) == norm


def test_good_draft_passes():
    v = check("Refunds are made within 5-7 business days after the quality check [1]. "
              "Your parcel is expected on 26 Dec.")
    assert v.passed and v.failures == []


@pytest.mark.parametrize("draft, failure", [
    ("", "empty"),
    ("x" * 1300 + " [1]", "too_long"),
    ("Refunds take 5-7 days [4].", "invalid_citation"),
    ("Refunds take 5-7 days.", "missing_citation"),
    ("Call us on 98765 43210 [1].", "pii_in_draft:PHONE"),
    ("We'll call <PHONE_3> [1].", "unknown_placeholder"),
    ("Your parcel arrives Dec 23-25 [1].", "unsupported_date"),
    ("Your order has been cancelled [1].", "done_claim"),
    ("We will give you a 10% discount for the delay [1].", "promise"),
    ("Refund will be processed today [1].", "promise"),
    ("Aapka refund 5-7 din mein aa jayega [1].", "wrong_language:hinglish"),
])
def test_each_code_check(draft, failure):
    v = check(draft, vault=PiiVault())
    assert not v.passed and failure in v.failures, v.failures


def test_done_claim_while_request_pending_even_if_evidence_mentions_cancel():
    v = check("Order cancel ho gaya hai [1].", language="hinglish", pending=True,
              evidence=EV + ['request_cancel_order: {"ok": true, "data": {"status": "pending_approval"}}'])
    assert "done_claim" in v.failures


def test_customers_own_placeholder_is_fine():
    vault = PiiVault(); vault.redact("9876543210")
    assert check("We'll call you on <PHONE_1> before delivery.", sources=[], vault=vault).passed


def test_hinglish_detection_and_dates():
    assert detect_language("Aapka order abhi dispatch nahi hua hai") == "hinglish"
    assert detect_language("Your order has not shipped yet") == "en"
    assert detect_language("आपका ऑर्डर") == "hi"
    assert date_keys("2-4 days, ₹499, #ZY2290") == set()               # ranges, money, order numbers aren't dates
    assert cited("a [1] b [3][2]") == {1, 2, 3}


def test_verifier_unsupported_critical_claim_fails_but_other_kinds_dont():
    def gw(claims):
        return SimpleNamespace(complete=lambda tenant, **kw: SimpleNamespace(parsed=VerifierResult(claims=claims)))
    bad = check("Your COD order ships soon [1].", gw=gw([{"quote": "COD order", "kind": "payment", "supported": False}]))
    assert "unsupported_claim" in bad.failures and bad.verifier_ran
    meh = check("Happy to help [1].", gw=gw([{"quote": "Happy to help", "kind": "other", "supported": False}]))
    assert meh.passed


def test_verifier_down_fails_closed():
    def down(tenant, **kw):
        raise LLMUnavailable("x")
    v = check("Refunds take 5-7 business days [1].", gw=SimpleNamespace(complete=down))
    assert not v.passed and v.failures == ["verifier_unavailable"]


def test_feedback_names_each_problem():
    v = check("Arrives Dec 23 [4].")
    fb = v.feedback()
    assert "invalid_citation" in fb and "unsupported_date" in fb and "ONLY facts" in fb
