import unittest

from import_catalog import HEADERS, build_snapshot, get_category


def row(sku, *, name="狩猎密码猫条", code="kw2034", minimum=1, base=4, discount="无",
        stock=2, state="售卖中", spec="15g", expired=""):
    return sku, name, spec, code, base, discount, stock, state, minimum, expired


class SnapshotTests(unittest.TestCase):
    def build(self, *rows):
        return build_snapshot(HEADERS, rows, "2026-12-06")

    def test_price_stock_and_hiding_boundaries(self):
        data = self.build(
            row("51186993285"),
            row("52830796811", minimum=10, discount=0.3),
            row("52830796812", minimum=10, name="另一个同号商品"),
            row("51185971725", code="KW5023", minimum=50, spec="50片起购"),
            row("51187222100", name="鲜朗猫粮", discount=2.5, stock=0, code="ZZ2034"),
            row("51187222101", discount="", stock=None),
            row("51187222102", discount=2, spec="10片起购"),
            row("51187222103", state="已下架"),
            row("51187222104", expired="是"),
        )
        products = {p["id"]: p for p in data["products"]}
        self.assertEqual(data["stats"]["active_specs"], 7)
        self.assertEqual(data["stats"]["visible"], 6)
        self.assertEqual(data["stats"]["merged_bulk"], 1)
        self.assertEqual(products["51186993285"]["priceKind"], "regular")
        self.assertEqual(products["52830796811"]["singleAlternativeId"], "51186993285")
        self.assertNotIn("singleAlternativeId", products["52830796812"])
        self.assertIsNone(products["51185971725"]["price"])
        self.assertEqual(products["51187222100"]["priceKind"], "snapshot")
        self.assertIsNone(products["51187222100"]["code"])
        self.assertIs(products["51187222100"]["inStock"], False)
        self.assertIsNone(products["51187222101"]["inStock"])
        self.assertIsNone(products["51187222101"]["price"])
        self.assertIsNone(products["51187222102"]["price"])
        self.assertNotIn("stock", products["51186993285"])

    def test_shelf_follows_code_even_when_title_mentions_another_product_type(self):
        data = self.build(
            row("51186993285", code="KW1054", name="猫砂除臭款"),
            row("51185971725", code="KW5023", name="宠物除臭尿垫"),
            row("51187222100", code="KW6080", name="猫砂盆"),
            row("51187222101", code="CSX632"),
            row("51187222102", code="KW7080"),
        )
        self.assertEqual([p["shelf"] for p in data["products"]], [1, 5, 6, None, None])

    def test_invalid_export_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "表头"):
            build_snapshot(HEADERS[:-1], [], "2026-12-06")
        with self.assertRaisesRegex(ValueError, "重复"):
            self.build(row("51186993285"), row("51186993285"))
        with self.assertRaisesRegex(ValueError, "没有可展示"):
            self.build(row("51186993285", state="已下架"))

    def test_category_prioritizes_product_type(self):
        for name, expected in [
            ("【猫砂盆】猫砂通用", "用品"),
            ("【逗猫棒】毛绒玩具", "用品"),
            ("【主食餐包】冒险与它全价主食狗饭", "狗粮"),
            ("【鲜肉湿粮】猫全价鲜肉湿粮", "猫粮"),
            ("【羊乳酸奶】宠物羊乳酸奶", "营养"),
            ("【小宠零食】仓鼠湿粮", "零食"),
        ]:
            self.assertEqual(get_category(name), expected)


if __name__ == "__main__":
    unittest.main()
