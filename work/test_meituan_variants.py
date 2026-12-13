from types import SimpleNamespace
import unittest

from check_meituan_variants import select_groups


class MembershipTests(unittest.TestCase):
    def setUp(self):
        self.old, self.items, self.paths, specs = {}, {}, {}, {}
        for n, parent in enumerate([1, 1, 1, 2, 2], 1):
            key = str(n)
            self.old[key] = dict(name="样品", spec=str(n), code="9001", quantity=2,
                                 minimum=10 if n == 3 else 1, originalPrice=10,
                                 shopDiscount=None, paths=["样品"])
            self.items[key] = (dict(id=parent), dict(id=n, code="KW9001"))
            specs[key] = SimpleNamespace(code="KW9001")
            self.paths[key] = ["样品"]
        self.active = {key: dict(row) for key, row in self.old.items()}
        self.reference = (SimpleNamespace(specs=specs), dict(products=[dict(id=k) for k in specs]), self.old)

    def groups(self):
        return select_groups(self.items, self.active, self.reference, self.paths)[0]

    def test_same_title_and_code_do_not_link_different_parents_or_tiers(self):
        self.assertEqual(self.groups(), [["1", "2"], ["4", "5"]])

    def test_new_member_blocks_whole_parent(self):
        self.old.pop("3")
        self.assertEqual(self.groups(), [["4", "5"]])

    def test_price_change_and_indistinguishable_specs(self):
        self.active["1"]["shopDiscount"] = 8
        self.old["4"]["spec"] = self.active["4"]["spec"] = " ５ "
        self.assertEqual(self.groups(), [])

    def test_raw_code_or_category_change(self):
        self.items["1"][1]["code"] = "other"
        self.paths["4"] = ["其他"]
        self.assertEqual(self.groups(), [])

    def test_missing_sku_or_invalid_parent(self):
        self.items["2"][0]["id"] = True
        with self.assertRaises(ValueError):
            self.groups()
        self.items.pop("2")
        with self.assertRaises(ValueError):
            self.groups()


if __name__ == "__main__":
    unittest.main()
