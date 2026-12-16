"""Integration tests for NTUST Smart Lunch Cloud (Flask + SQLite)."""

from __future__ import annotations

import os
import tempfile
import unittest

from app import create_app, db


class SmartLunchTestCase(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.db_path = os.path.join(self.tmp_dir.name, "test_smart_lunch.db")
        self.app = create_app(db_path=self.db_path)
        self.app.config["TESTING"] = True
        self.client = self.app.test_client()

    def tearDown(self) -> None:
        with self.app.app_context():
            db.session.remove()
            db.engine.dispose()
        self.tmp_dir.cleanup()

    def test_index_and_initial_seed_menus(self) -> None:
        res = self.client.get("/")
        self.assertEqual(res.status_code, 200)
        html = res.get_data(as_text=True)
        self.assertIn("台科大智能午餐導航員", html)
        self.assertIn("第三學餐（9 店）", html)

        state_res = self.client.get("/api/state")
        self.assertEqual(state_res.status_code, 200)
        data = state_res.get_json()

        stores = data["stores"]
        self.assertEqual(len(stores), 18)
        cafe1 = [s for s in stores if s["cafeteria"] == "第一學餐"]
        cafe3 = [s for s in stores if s["cafeteria"] == "第三學餐"]
        self.assertEqual(len(cafe1), 9)
        self.assertEqual(len(cafe3), 9)

        store_ids = {s["id"] for s in stores}
        self.assertIn("xiaohanjia", store_ids)
        self.assertIn("mongkok", store_ids)

        dishes = data["dishes"]
        # 小韓家獨立建置驗證
        xiao_dishes = {d["name"]: d for d in dishes if d["storeId"] == "xiaohanjia"}
        self.assertEqual(len(xiao_dishes), 19)
        self.assertEqual(xiao_dishes["招牌秘醬烤牛肉飯卷"]["price"], 85)
        self.assertEqual(xiao_dishes["3號餐加購：搭洋釀炸雞小份"]["price"], 60)
        self.assertTrue(xiao_dishes["鮮嫩時蔬紫菜飯卷"]["vegetarian"])

        # 京都日式料理：移除舊品項與膠帶停售項，更新為新菜單
        kyoto_dishes = {d["name"]: d for d in dishes if d["storeId"] == "kyoto"}
        self.assertEqual(len(kyoto_dishes), 28)
        self.assertEqual(kyoto_dishes["赤魂燒牛定食"]["price"], 99)
        self.assertEqual(kyoto_dishes["豚角煮丼"]["price"], 105)
        self.assertEqual(kyoto_dishes["豬排丼"]["price"], 85)
        self.assertNotIn("炸豬排蛋包飯", kyoto_dishes)
        self.assertNotIn("燒肉丼（無菜）", kyoto_dishes)
        self.assertNotIn("柳葉魚丼", kyoto_dishes)

        # 天津蔥抓餅：校對價格與無糖豆漿
        tianjin_dishes = {d["name"]: d for d in dishes if d["storeId"] == "tianjin"}
        self.assertEqual(len(tianjin_dishes), 27)
        self.assertEqual(tianjin_dishes["蔥抓餅加蛋"]["price"], 45)
        self.assertEqual(tianjin_dishes["9號餐：抓餅+總匯(雞塊3+熱狗3+薯餅1)+紅茶"]["price"], 110)
        self.assertEqual(tianjin_dishes["18號餐：抓餅+三寶(火腿+香雞+豬排)+紅茶"]["price"], 75)
        self.assertEqual(tianjin_dishes["無糖豆漿（單點）"]["price"], 25)
        self.assertEqual(tianjin_dishes["奶茶（單點）"]["price"], 25)

        # 旺角一號：補齊實拍菜單（12 項）
        mongkok_dishes = {d["name"]: d for d in dishes if d["storeId"] == "mongkok"}
        self.assertEqual(len(mongkok_dishes), 12)
        self.assertEqual(mongkok_dishes["1號：招牌香煎冬菇肉餅飯"]["price"], 100)
        self.assertEqual(mongkok_dishes["9號：菜飯"]["price"], 60)
        self.assertTrue(mongkok_dishes["9號：菜飯"]["vegetarian"])
        self.assertEqual(mongkok_dishes["12號：超豪華招牌飯"]["price"], 150)

    def test_auth_validation(self) -> None:
        bad_stu = self.client.post("/api/auth/student", json={"studentId": "12345"})
        self.assertEqual(bad_stu.status_code, 400)

        ok_stu = self.client.post("/api/auth/student", json={"studentId": "M11415003"})
        self.assertEqual(ok_stu.status_code, 200)
        self.assertEqual(len(ok_stu.get_json()["state"]["studentProfile"]["weeklyHistory"]), 4)

        bad_vendor = self.client.post(
            "/api/auth/vendor", json={"account": "vendor18", "password": "wrong"}
        )
        self.assertEqual(bad_vendor.status_code, 401)

        ok_vendor = self.client.post(
            "/api/auth/vendor", json={"account": "vendor18", "password": "ntust18"}
        )
        self.assertEqual(ok_vendor.status_code, 200)
        self.assertEqual(ok_vendor.get_json()["store"]["name"], "小韓家")

    def test_order_favorite_review_and_vendor_workflow(self) -> None:
        state = self.client.get("/api/state?student_id=B11404129").get_json()
        xiao_dish = next(
            d for d in state["dishes"] if d["storeId"] == "xiaohanjia" and d["name"] == "炸醬麵"
        )
        xiao_store_before = next(s for s in state["stores"] if s["id"] == "xiaohanjia")

        # 學生下單（初始進度為 received）
        ord_res = self.client.post(
            "/api/orders",
            json={"studentId": "B11404129", "dishId": xiao_dish["id"]},
        )
        self.assertEqual(ord_res.status_code, 201)
        ord_data = ord_res.get_json()
        order_id = ord_data["order"]["id"]
        self.assertEqual(ord_data["order"]["status"], "received")
        self.assertFalse(ord_data["order"]["completed"])
        self.assertGreater(ord_data["order"]["estimatedWaitMinutes"], 0)
        xiao_after = next(s for s in ord_data["state"]["stores"] if s["id"] == "xiaohanjia")
        self.assertEqual(xiao_after["activeOrders"], xiao_store_before["activeOrders"] + 1)
        self.assertEqual(xiao_after["weeklySales"], xiao_store_before["weeklySales"] + 1)
        self.assertEqual(len(ord_data["state"]["studentProfile"]["todayOrders"]), 1)
        self.assertEqual(ord_data["state"]["studentProfile"]["todayOrders"][0]["status"], "received")

        # 尚未備妥前學生不可直接確認取餐
        early_pickup = self.client.post(
            f"/api/orders/{order_id}/pickup",
            json={"studentId": "B11404129"},
        )
        self.assertEqual(early_pickup.status_code, 400)

        # 店家更新進度：received -> preparing（仍佔用 activeOrders）
        prep_res = self.client.patch(
            f"/api/vendor/orders/{order_id}/status",
            json={"storeId": "xiaohanjia", "status": "preparing"},
        )
        self.assertEqual(prep_res.status_code, 200)
        self.assertEqual(prep_res.get_json()["order"]["status"], "preparing")
        self.assertFalse(prep_res.get_json()["order"]["completed"])
        xiao_prep = next(s for s in prep_res.get_json()["state"]["stores"] if s["id"] == "xiaohanjia")
        self.assertEqual(xiao_prep["activeOrders"], xiao_store_before["activeOrders"] + 1)

        # 店家更新進度：preparing -> ready（可取餐，activeOrders 減 1）
        ready_res = self.client.patch(
            f"/api/vendor/orders/{order_id}/status",
            json={"storeId": "xiaohanjia", "status": "ready"},
        )
        self.assertEqual(ready_res.status_code, 200)
        self.assertEqual(ready_res.get_json()["order"]["status"], "ready")
        self.assertTrue(ready_res.get_json()["order"]["completed"])
        xiao_ready = next(s for s in ready_res.get_json()["state"]["stores"] if s["id"] == "xiaohanjia")
        self.assertEqual(xiao_ready["activeOrders"], xiao_store_before["activeOrders"])

        # 學生確認已取餐：ready -> picked_up
        pickup_res = self.client.post(
            f"/api/orders/{order_id}/pickup",
            json={"studentId": "B11404129"},
        )
        self.assertEqual(pickup_res.status_code, 200)
        self.assertEqual(pickup_res.get_json()["order"]["status"], "picked_up")
        self.assertEqual(
            pickup_res.get_json()["state"]["studentProfile"]["todayOrders"][0]["status"],
            "picked_up",
        )

        # 收藏切換
        fav_res = self.client.post(
            "/api/favorites/toggle", json={"studentId": "B11404129", "storeId": "xiaohanjia"}
        )
        self.assertEqual(fav_res.status_code, 200)
        self.assertTrue(fav_res.get_json()["isFavorite"])

        # 評價 + 店家回覆
        rev_res = self.client.post(
            "/api/reviews",
            json={
                "studentId": "B11404129",
                "storeId": "xiaohanjia",
                "stars": 5,
                "comment": "炸醬麵很香！",
            },
        )
        self.assertEqual(rev_res.status_code, 201)
        rev_id = rev_res.get_json()["review"]["id"]

        reply_res = self.client.patch(
            f"/api/vendor/reviews/{rev_id}/reply",
            json={"storeId": "xiaohanjia", "vendorReply": "感謝同學支持！"},
        )
        self.assertEqual(reply_res.status_code, 200)
        self.assertEqual(reply_res.get_json()["review"]["vendorReply"], "感謝同學支持！")

        # 店家標記售完後不可點餐
        sold_res = self.client.post(
            f"/api/vendor/dishes/{xiao_dish['id']}/toggle-soldout",
            json={"storeId": "xiaohanjia"},
        )
        self.assertEqual(sold_res.status_code, 200)
        self.assertTrue(sold_res.get_json()["dish"]["soldOut"])

        blocked_ord = self.client.post(
            "/api/orders",
            json={"studentId": "B11404129", "dishId": xiao_dish["id"]},
        )
        self.assertEqual(blocked_ord.status_code, 400)

        # 店家新增品項與出餐完成
        add_res = self.client.post(
            "/api/vendor/dishes",
            json={
                "storeId": "xiaohanjia",
                "name": "期間限定韓式魚板串",
                "category": "小菜/加購",
                "price": 35,
                "kcal": 110,
                "protein": 8,
            },
        )
        self.assertEqual(add_res.status_code, 201)

        complete_all_res = self.client.post(
            "/api/vendor/orders/complete-all",
            json={"storeId": "xiaohanjia"},
        )
        self.assertEqual(complete_all_res.status_code, 200)
        xiao_done = next(
            s for s in complete_all_res.get_json()["state"]["stores"] if s["id"] == "xiaohanjia"
        )
        self.assertEqual(xiao_done["activeOrders"], 0)

        # 重置資料庫
        reset_res = self.client.post("/api/reset?student_id=B11404129")
        self.assertEqual(reset_res.status_code, 200)
        reset_state = reset_res.get_json()["state"]
        self.assertEqual(len(reset_state["studentProfile"]["todayOrders"]), 0)
        self.assertNotIn("xiaohanjia", reset_state["studentProfile"]["favoriteStoreIds"])


if __name__ == "__main__":
    unittest.main()
