import unittest

from import_catalog import HEADERS, build_snapshot
from test_import_catalog import row


SINGLE, TEN, TWENTY, FIVE, REUSED = ("51185331395", "52834971444", "52834971445", "89900000005", "89900000006")


def proof(*members):
    return {"version": 1, "groups": [{"key": "tested-parent", "members": list(members), "tierUnit": "条"}]}


def sku(sku_id, spec, **fields):
    return row(sku_id, spec=spec, code="kw2099", name=fields.pop("name", "同款狗狗零食"), **fields)


class VariantSyncTests(unittest.TestCase):
    def test_add_confirmed_variant_and_remove_only_delisted_variant(self):
        records = [sku(SINGLE, "单支", base=1, discount=.76),
                   sku(TEN, "10条起购", minimum=10, base=.6),
                   sku(TWENTY, "20条起购", minimum=20, base=.5)]
        initial = build_snapshot(HEADERS, records, "2026-12-07", variant_groups=proof(SINGLE, TEN, TWENTY))
        new = sku(FIVE, "5条起购", minimum=5, base=.8)
        other = sku(REUSED, "单支", name="不是同一个商品")
        pending = build_snapshot(HEADERS, [*records, new, other], "2026-12-08",
                                 variant_groups=proof(SINGLE, TEN, TWENTY))
        updated = build_snapshot(HEADERS, [records[0], *records[2:], new, other,
                                 sku(TEN, "10条起购", minimum=10, base=.6, state="已下架")],
                                 "2026-12-08", variant_groups=proof(SINGLE, TEN, TWENTY, FIVE))
        self.assertEqual(initial["stats"]["visible"], 1)
        self.assertEqual([p["id"] for p in pending["groupReview"]], [FIVE])
        self.assertNotIn("groupId", next(p for p in pending["products"] if p["id"] == FIVE))
        self.assertEqual(updated["stats"]["visible"], 2)
        by_id = {p["id"]: p for p in updated["products"]}
        self.assertNotIn(TEN, by_id)
        self.assertNotIn("groupId", by_id[REUSED])
        self.assertEqual({p["groupId"] for p in by_id.values() if "groupId" in p}, {"tested-parent"})
        self.assertEqual([(by_id[i]["offer"]["unitPrice"], by_id[i]["offer"]["minimumTotal"])
                          for i in (SINGLE, FIVE, TWENTY)], [(.76, .76), (.8, 4), (.5, 10)])

    def test_inconsistent_scheme_or_unverified_price_does_not_borrow_a_price(self):
        records = [sku(SINGLE, "单支", base=1), sku(TEN, "20条起购", minimum=10, base=.6),
                   sku(TWENTY, "20条起购", minimum=20, base=.6, discount=.5)]
        result = build_snapshot(HEADERS, records, "2026-12-08", variant_groups=proof(SINGLE, TEN, TWENTY))
        self.assertTrue(all("offer" not in p and p["price"] is None for p in result["products"][1:]))
        with self.assertRaisesRegex(ValueError, "重复"):
            build_snapshot(HEADERS, records, "2026-12-08", variant_groups=proof(SINGLE, SINGLE))


if __name__ == "__main__":
    unittest.main()
