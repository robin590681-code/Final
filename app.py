"""NTUST Smart Lunch Cloud (台科大智能午餐導航員) - Flask + SQLite Backend."""

from __future__ import annotations

import os
import re
import uuid
from datetime import datetime
from typing import Any

from flask import Flask, jsonify, render_template, request
from flask_sqlalchemy import SQLAlchemy
from sqlalchemy import event, text

import seed_data

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
STUDENT_ID_PATTERN = re.compile(r"^[ABDM]\d{8}$")
CROWD_PENALTY = {"smooth": 0, "moderate": 3, "crowded": 6}
VALID_STATUSES = {"open", "early_close", "closed"}
VALID_CROWDS = {"smooth", "moderate", "crowded"}
VALID_ORDER_STATUSES = {"received", "preparing", "ready", "picked_up"}
ACTIVE_ORDER_STATUSES = {"received", "preparing"}

db = SQLAlchemy()


class AppSetting(db.Model):
    __tablename__ = "app_settings"

    key = db.Column(db.String(64), primary_key=True)
    value = db.Column(db.String(255), nullable=False)


class Store(db.Model):
    __tablename__ = "stores"

    id = db.Column(db.String(64), primary_key=True)
    cafeteria = db.Column(db.String(32), nullable=False)
    name = db.Column(db.String(64), nullable=False)
    display_name = db.Column(db.String(96), nullable=False)
    account = db.Column(db.String(64), unique=True, nullable=False)
    password = db.Column(db.String(64), nullable=False)
    status = db.Column(db.String(24), nullable=False, default="open")
    holiday_open = db.Column(db.Boolean, nullable=False, default=False)
    crowd = db.Column(db.String(24), nullable=False, default="smooth")
    active_orders = db.Column(db.Integer, nullable=False, default=0)
    weekly_sales = db.Column(db.Integer, nullable=False, default=0)
    base_prep_minutes = db.Column(db.Integer, nullable=False, default=4)
    hours_note = db.Column(db.String(255), nullable=False, default="")
    note = db.Column(db.String(255), nullable=False, default="")
    sort_order = db.Column(db.Integer, nullable=False, default=0)

    dishes = db.relationship("Dish", backref="store", cascade="all, delete-orphan", lazy=True)
    reviews = db.relationship("Review", backref="store", cascade="all, delete-orphan", lazy=True)
    orders = db.relationship("Order", backref="store", cascade="all, delete-orphan", lazy=True)

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "cafeteria": self.cafeteria,
            "name": self.name,
            "displayName": self.display_name,
            "account": self.account,
            "password": self.password,
            "status": self.status,
            "holidayOpen": bool(self.holiday_open),
            "crowd": self.crowd,
            "activeOrders": self.active_orders,
            "weeklySales": self.weekly_sales,
            "basePrepMinutes": self.base_prep_minutes,
            "hoursNote": self.hours_note,
            "note": self.note,
        }


class Dish(db.Model):
    __tablename__ = "dishes"

    id = db.Column(db.String(96), primary_key=True)
    store_id = db.Column(db.String(64), db.ForeignKey("stores.id", ondelete="CASCADE"), nullable=False, index=True)
    name = db.Column(db.String(128), nullable=False)
    category = db.Column(db.String(64), nullable=False)
    price = db.Column(db.Integer, nullable=False)
    kcal = db.Column(db.Integer, nullable=False, default=0)
    protein = db.Column(db.Integer, nullable=False, default=0)
    vegetarian = db.Column(db.Boolean, nullable=False, default=False)
    muslim_friendly = db.Column(db.Boolean, nullable=False, default=False)
    sold_out = db.Column(db.Boolean, nullable=False, default=False)
    note = db.Column(db.String(255), nullable=False, default="")
    sort_order = db.Column(db.Integer, nullable=False, default=0)

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "storeId": self.store_id,
            "name": self.name,
            "category": self.category,
            "price": self.price,
            "kcal": self.kcal,
            "protein": self.protein,
            "vegetarian": bool(self.vegetarian),
            "muslimFriendly": bool(self.muslim_friendly),
            "soldOut": bool(self.sold_out),
            "note": self.note,
        }


class Order(db.Model):
    __tablename__ = "orders"

    seq = db.Column(db.Integer, primary_key=True, autoincrement=True)
    id = db.Column(db.String(96), unique=True, nullable=False)
    store_id = db.Column(db.String(64), db.ForeignKey("stores.id", ondelete="CASCADE"), nullable=False, index=True)
    dish_id = db.Column(db.String(96), nullable=True)
    dish_name = db.Column(db.String(128), nullable=False)
    student_id = db.Column(db.String(32), nullable=False, index=True)
    price = db.Column(db.Integer, nullable=False)
    kcal = db.Column(db.Integer, nullable=False, default=0)
    protein = db.Column(db.Integer, nullable=False, default=0)
    day_label = db.Column(db.String(16), nullable=False, default="今日")
    order_time = db.Column(db.String(16), nullable=False, default="12:00")
    status = db.Column(db.String(24), nullable=False, default="received")
    status_time = db.Column(db.String(16), nullable=False, default="")
    completed = db.Column(db.Boolean, nullable=False, default=False)
    is_historical = db.Column(db.Boolean, nullable=False, default=False)
    created_at = db.Column(db.DateTime, nullable=False, default=datetime.now)

    def to_queue_dict(self, queue_ahead: int = 0, estimated_wait: int = 0) -> dict[str, Any]:
        return {
            "id": self.id,
            "storeId": self.store_id,
            "dishName": self.dish_name,
            "studentId": self.student_id,
            "price": self.price,
            "time": self.order_time,
            "status": self.status,
            "statusTime": self.status_time or self.order_time,
            "completed": bool(self.completed),
            "queueAhead": queue_ahead,
            "estimatedWaitMinutes": estimated_wait,
        }

    def to_history_dict(
        self,
        store_name: str,
        queue_ahead: int = 0,
        estimated_wait: int = 0,
    ) -> dict[str, Any]:
        return {
            "id": self.id,
            "day": self.day_label,
            "storeId": self.store_id,
            "storeName": store_name,
            "dishName": self.dish_name,
            "price": self.price,
            "kcal": self.kcal,
            "protein": self.protein,
            "time": self.order_time,
            "status": self.status,
            "statusTime": self.status_time or self.order_time,
            "completed": bool(self.completed),
            "queueAhead": queue_ahead,
            "estimatedWaitMinutes": estimated_wait,
        }


class Favorite(db.Model):
    __tablename__ = "favorites"
    __table_args__ = (db.UniqueConstraint("student_id", "store_id", name="uq_student_store_fav"),)

    id = db.Column(db.Integer, primary_key=True)
    student_id = db.Column(db.String(32), nullable=False, index=True)
    store_id = db.Column(db.String(64), db.ForeignKey("stores.id", ondelete="CASCADE"), nullable=False, index=True)


class Review(db.Model):
    __tablename__ = "reviews"

    seq = db.Column(db.Integer, primary_key=True, autoincrement=True)
    id = db.Column(db.String(96), unique=True, nullable=False)
    store_id = db.Column(db.String(64), db.ForeignKey("stores.id", ondelete="CASCADE"), nullable=False, index=True)
    student_id = db.Column(db.String(32), nullable=False)
    stars = db.Column(db.Integer, nullable=False)
    comment = db.Column(db.Text, nullable=False)
    created_at_label = db.Column(db.String(32), nullable=False)
    vendor_reply = db.Column(db.Text, nullable=False, default="")

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "studentId": self.student_id,
            "stars": self.stars,
            "comment": self.comment,
            "createdAt": self.created_at_label,
            "vendorReply": self.vendor_reply,
        }


def _get_day_mode() -> str:
    setting = db.session.get(AppSetting, "day_mode")
    return setting.value if setting else "weekday"


def _ensure_student_history(student_id: str) -> None:
    has_history = (
        Order.query.filter_by(student_id=student_id, is_historical=True).first()
        is not None
    )
    if has_history:
        return

    for idx, item in enumerate(seed_data.INITIAL_WEEKLY_HISTORY_TEMPLATE, start=1):
        db.session.add(
            Order(
                id=f"hist-{student_id}-{idx}",
                store_id=item["store_id"],
                dish_id=None,
                dish_name=item["dish_name"],
                student_id=student_id,
                price=item["price"],
                kcal=item["kcal"],
                protein=item["protein"],
                day_label=item["day_label"],
                order_time="12:15",
                status="picked_up",
                status_time="12:15",
                completed=True,
                is_historical=True,
            )
        )
    db.session.commit()


def _seed_database() -> None:
    db.session.add(AppSetting(key="day_mode", value="weekday"))

    for idx, store_cfg in enumerate(seed_data.build_initial_stores(), start=1):
        db.session.add(Store(sort_order=idx, **store_cfg))
    db.session.flush()

    for dish_cfg in seed_data.build_initial_dishes():
        db.session.add(Dish(**dish_cfg))

    for rev_cfg in seed_data.INITIAL_REVIEWS:
        db.session.add(Review(**rev_cfg))

    for ord_cfg in seed_data.INITIAL_PENDING_ORDERS:
        completed = bool(ord_cfg["completed"])
        db.session.add(
            Order(
                id=ord_cfg["id"],
                store_id=ord_cfg["store_id"],
                dish_id=ord_cfg["dish_id"],
                dish_name=ord_cfg["dish_name"],
                student_id=ord_cfg["student_id"],
                price=ord_cfg["price"],
                kcal=ord_cfg["kcal"],
                protein=ord_cfg["protein"],
                day_label="今日",
                order_time=ord_cfg["order_time"],
                status=ord_cfg.get("status", "ready" if completed else "received"),
                status_time=ord_cfg.get("status_time", ord_cfg["order_time"]),
                completed=completed,
                is_historical=False,
            )
        )

    for student_id, store_ids in seed_data.DEFAULT_FAVORITES_BY_STUDENT.items():
        for store_id in store_ids:
            db.session.add(Favorite(student_id=student_id, store_id=store_id))

    db.session.commit()
    for student_id in seed_data.DEFAULT_FAVORITES_BY_STUDENT:
        _ensure_student_history(student_id)


def _reset_database() -> None:
    Review.query.delete()
    Favorite.query.delete()
    Order.query.delete()
    Dish.query.delete()
    Store.query.delete()
    AppSetting.query.delete()
    db.session.commit()
    _seed_database()


def _build_active_order_index(stores_by_id: dict[str, Store]) -> dict[str, list[int]]:
    active_orders = (
        Order.query.filter_by(is_historical=False, completed=False)
        .order_by(Order.seq.asc())
        .all()
    )
    seqs_by_store: dict[str, list[int]] = {sid: [] for sid in stores_by_id}
    for ord_item in active_orders:
        seqs_by_store.setdefault(ord_item.store_id, []).append(ord_item.seq)
    return seqs_by_store


def _calc_order_progress_metrics(
    order: Order,
    store: Store | None,
    active_seqs_by_store: dict[str, list[int]],
) -> tuple[int, int]:
    if order.is_historical or order.completed or order.status in {"ready", "picked_up"} or not store:
        return 0, 0

    seqs = active_seqs_by_store.get(order.store_id, [])
    walkin_offset = max(0, store.active_orders - len(seqs))
    db_ahead = sum(1 for s in seqs if s < order.seq)
    queue_ahead = walkin_offset + db_ahead

    if order.status == "preparing":
        est_wait = max(1, (store.base_prep_minutes + 1) // 2 + queue_ahead * 2)
    else:
        penalty = CROWD_PENALTY.get(store.crowd, 0)
        est_wait = store.base_prep_minutes + (queue_ahead + 1) * 2 + penalty
    return queue_ahead, est_wait


def _apply_order_status(order: Order, store: Store, next_status: str, now_time: str) -> None:
    was_active = not order.completed
    will_be_completed = next_status in {"ready", "picked_up"}

    if was_active and will_be_completed:
        store.active_orders = max(0, store.active_orders - 1)
    elif not was_active and not will_be_completed:
        store.active_orders += 1

    order.status = next_status
    order.completed = will_be_completed
    order.status_time = now_time


def _ensure_order_columns() -> None:
    cols = {
        row[1]
        for row in db.session.execute(text("PRAGMA table_info(orders)")).fetchall()
    }
    changed = False
    if "status" not in cols:
        db.session.execute(
            text("ALTER TABLE orders ADD COLUMN status VARCHAR(24) NOT NULL DEFAULT 'received'")
        )
        db.session.execute(
            text("UPDATE orders SET status = 'picked_up' WHERE is_historical = 1")
        )
        db.session.execute(
            text("UPDATE orders SET status = 'ready' WHERE is_historical = 0 AND completed = 1")
        )
        changed = True
    if "status_time" not in cols:
        db.session.execute(
            text("ALTER TABLE orders ADD COLUMN status_time VARCHAR(16) NOT NULL DEFAULT ''")
        )
        db.session.execute(
            text("UPDATE orders SET status_time = order_time WHERE status_time = ''")
        )
        changed = True
    if changed:
        db.session.commit()


def _build_student_profile(
    student_id: str,
    stores_by_id: dict[str, Store] | None = None,
    active_seqs_by_store: dict[str, list[int]] | None = None,
) -> dict[str, Any]:
    _ensure_student_history(student_id)
    if stores_by_id is None:
        stores_by_id = {s.id: s for s in Store.query.all()}
    if active_seqs_by_store is None:
        active_seqs_by_store = _build_active_order_index(stores_by_id)

    favs = [
        f.store_id
        for f in Favorite.query.filter_by(student_id=student_id).order_by(Favorite.id.asc()).all()
    ]
    all_orders = (
        Order.query.filter_by(student_id=student_id)
        .order_by(Order.is_historical.desc(), Order.seq.asc())
        .all()
    )
    today_orders = []
    weekly_history = []
    for o in all_orders:
        store = stores_by_id.get(o.store_id)
        store_name = store.display_name if store else o.store_id
        queue_ahead, est_wait = _calc_order_progress_metrics(o, store, active_seqs_by_store)
        item = o.to_history_dict(store_name, queue_ahead=queue_ahead, estimated_wait=est_wait)
        weekly_history.append(item)
        if not o.is_historical:
            today_orders.append(item)

    return {
        "favoriteStoreIds": favs,
        "todayOrders": today_orders,
        "weeklyHistory": weekly_history,
    }


def _build_state_payload(student_id: str | None = None) -> dict[str, Any]:
    stores = Store.query.order_by(Store.sort_order.asc()).all()
    stores_by_id = {s.id: s for s in stores}
    active_seqs_by_store = _build_active_order_index(stores_by_id)
    dishes = Dish.query.order_by(Dish.sort_order.asc(), Dish.id.asc()).all()
    reviews = Review.query.order_by(Review.seq.desc()).all()
    pending_queue = (
        Order.query.filter_by(is_historical=False)
        .order_by(Order.seq.desc())
        .all()
    )

    reviews_by_store: dict[str, list[dict[str, Any]]] = {}
    for rev in reviews:
        reviews_by_store.setdefault(rev.store_id, []).append(rev.to_dict())

    queue_payload = []
    for ord_item in pending_queue:
        store = stores_by_id.get(ord_item.store_id)
        queue_ahead, est_wait = _calc_order_progress_metrics(
            ord_item, store, active_seqs_by_store
        )
        queue_payload.append(
            ord_item.to_queue_dict(queue_ahead=queue_ahead, estimated_wait=est_wait)
        )

    payload: dict[str, Any] = {
        "dayMode": _get_day_mode(),
        "stores": [s.to_dict() for s in stores],
        "dishes": [d.to_dict() for d in dishes],
        "reviews": reviews_by_store,
        "orderQueue": queue_payload,
    }

    if student_id:
        payload["studentProfile"] = _build_student_profile(
            student_id,
            stores_by_id=stores_by_id,
            active_seqs_by_store=active_seqs_by_store,
        )

    return payload


def _ensure_mongkok_menu_seeded() -> None:
    mongkok = db.session.get(Store, "mongkok")
    if not mongkok:
        return
    if Dish.query.filter_by(store_id="mongkok").count() == 0:
        for dish_cfg in seed_data.build_initial_dishes():
            if dish_cfg["store_id"] == "mongkok":
                db.session.add(Dish(**dish_cfg))
        if "待補拍" in mongkok.note or "待補拍" in mongkok.hours_note:
            mongkok.status = "open"
            mongkok.base_prep_minutes = 5
            mongkok.hours_note = "平日午晚餐｜香港家常菜吃好食堂（已套用校內優惠價）"
            mongkok.note = "香港家常菜｜吃好食堂"
        db.session.commit()


def _is_store_open(store: Store, day_mode: str) -> bool:
    if store.status != "open":
        return False
    if day_mode == "holiday":
        return bool(store.holiday_open)
    return True


def _calc_wait_minutes(store: Store) -> int:
    penalty = CROWD_PENALTY.get(store.crowd, 0)
    return store.base_prep_minutes + store.active_orders * 2 + penalty


def create_app(db_path: str | None = None) -> Flask:
    app = Flask(
        __name__,
        template_folder=os.path.join(BASE_DIR, "templates"),
        static_folder=os.path.join(BASE_DIR, "static"),
    )

    if db_path is None:
        instance_dir = os.path.join(BASE_DIR, "instance")
        os.makedirs(instance_dir, exist_ok=True)
        db_path = os.path.join(instance_dir, "smart_lunch.db")

    app.config["SQLALCHEMY_DATABASE_URI"] = f"sqlite:///{db_path}"
    app.config["SQLALCHEMY_TRACK_MODIFICATIONS"] = False

    db.init_app(app)

    with app.app_context():
        @event.listens_for(db.engine, "connect")
        def _set_sqlite_pragma(dbapi_connection: Any, _connection_record: Any) -> None:
            cursor = dbapi_connection.cursor()
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.close()

        db.create_all()
        _ensure_order_columns()
        if Store.query.count() == 0:
            _seed_database()
        _ensure_mongkok_menu_seeded()

    @app.route("/")
    def index() -> str:
        return render_template("index.html")

    @app.route("/api/state", methods=["GET"])
    def api_get_state() -> Any:
        student_id = (request.args.get("student_id") or "").strip().upper() or None
        if student_id and not STUDENT_ID_PATTERN.match(student_id):
            student_id = None
        return jsonify(_build_state_payload(student_id)), 200

    @app.route("/api/auth/student", methods=["POST"])
    def api_auth_student() -> Any:
        data = request.get_json(silent=True) or {}
        raw_id = str(data.get("studentId") or "").strip().upper()
        if not STUDENT_ID_PATTERN.match(raw_id):
            return jsonify({"error": "請輸入正確台科大學號格式（例如 B11404129 或 M11415003）。"}), 400

        _ensure_student_history(raw_id)
        return jsonify({"studentId": raw_id, "state": _build_state_payload(raw_id)}), 200

    @app.route("/api/auth/vendor", methods=["POST"])
    def api_auth_vendor() -> Any:
        data = request.get_json(silent=True) or {}
        account = str(data.get("account") or "").strip()
        password = str(data.get("password") or "").strip()
        store = Store.query.filter_by(account=account, password=password).first()
        if not store:
            return jsonify({"error": "店家帳號或密碼錯誤，請確認後重試（可使用一鍵填入測試帳密）。"}), 401
        return jsonify({"store": store.to_dict(), "state": _build_state_payload()}), 200

    @app.route("/api/day-mode", methods=["POST"])
    def api_set_day_mode() -> Any:
        data = request.get_json(silent=True) or {}
        requested = data.get("dayMode")
        setting = db.session.get(AppSetting, "day_mode")
        if not setting:
            setting = AppSetting(key="day_mode", value="weekday")
            db.session.add(setting)

        if requested in {"weekday", "holiday"}:
            setting.value = requested
        else:
            setting.value = "holiday" if setting.value == "weekday" else "weekday"
        db.session.commit()
        return jsonify({"dayMode": setting.value}), 200

    @app.route("/api/orders", methods=["POST"])
    def api_create_order() -> Any:
        data = request.get_json(silent=True) or {}
        student_id = str(data.get("studentId") or "").strip().upper()
        dish_id = str(data.get("dishId") or "").strip()

        if not STUDENT_ID_PATTERN.match(student_id):
            return jsonify({"error": "無效的學生學號"}), 400

        dish = db.session.get(Dish, dish_id)
        if not dish:
            return jsonify({"error": "找不到指定餐點"}), 404

        store = db.session.get(Store, dish.store_id)
        day_mode = _get_day_mode()
        if not store or not _is_store_open(store, day_mode) or dish.sold_out:
            return jsonify({"error": "該餐點目前休息中或已售完，無法點餐！"}), 400

        now_time = datetime.now().strftime("%H:%M")
        store.active_orders += 1
        store.weekly_sales += 1

        order = Order(
            id=f"ord-{uuid.uuid4().hex[:12]}",
            store_id=store.id,
            dish_id=dish.id,
            dish_name=dish.name,
            student_id=student_id,
            price=dish.price,
            kcal=dish.kcal,
            protein=dish.protein,
            day_label="今日",
            order_time=now_time,
            status="received",
            status_time=now_time,
            completed=False,
            is_historical=False,
        )
        db.session.add(order)
        db.session.commit()

        active_seqs = _build_active_order_index({store.id: store})
        queue_ahead, est_wait = _calc_order_progress_metrics(order, store, active_seqs)

        return (
            jsonify(
                {
                    "order": order.to_queue_dict(queue_ahead=queue_ahead, estimated_wait=est_wait),
                    "storeName": store.display_name,
                    "waitMinutes": _calc_wait_minutes(store),
                    "state": _build_state_payload(student_id),
                }
            ),
            201,
        )

    @app.route("/api/orders/<order_id>/pickup", methods=["POST"])
    def api_student_pickup_order(order_id: str) -> Any:
        data = request.get_json(silent=True) or {}
        student_id = str(data.get("studentId") or "").strip().upper()
        if not STUDENT_ID_PATTERN.match(student_id):
            return jsonify({"error": "無效的學生學號"}), 400

        order = Order.query.filter_by(id=order_id, student_id=student_id, is_historical=False).first()
        if not order:
            return jsonify({"error": "找不到指定訂單"}), 404

        if order.status in ACTIVE_ORDER_STATUSES:
            return jsonify({"error": "餐點尚在準備中，待店家通知可取餐後再確認取餐。"}), 400

        store = db.session.get(Store, order.store_id)
        if order.status != "picked_up" and store:
            _apply_order_status(order, store, "picked_up", datetime.now().strftime("%H:%M"))
            db.session.commit()

        return jsonify({"order": order.to_queue_dict(), "state": _build_state_payload(student_id)}), 200

    @app.route("/api/favorites/toggle", methods=["POST"])
    def api_toggle_favorite() -> Any:
        data = request.get_json(silent=True) or {}
        student_id = str(data.get("studentId") or "").strip().upper()
        store_id = str(data.get("storeId") or "").strip()

        if not STUDENT_ID_PATTERN.match(student_id):
            return jsonify({"error": "無效的學生學號"}), 400
        store = db.session.get(Store, store_id)
        if not store:
            return jsonify({"error": "找不到指定店家"}), 404

        existing = Favorite.query.filter_by(student_id=student_id, store_id=store_id).first()
        if existing:
            db.session.delete(existing)
            is_fav = False
        else:
            db.session.add(Favorite(student_id=student_id, store_id=store_id))
            is_fav = True
        db.session.commit()

        return (
            jsonify(
                {
                    "isFavorite": is_fav,
                    "storeName": store.display_name,
                    "state": _build_state_payload(student_id),
                }
            ),
            200,
        )

    @app.route("/api/reviews", methods=["POST"])
    def api_create_review() -> Any:
        data = request.get_json(silent=True) or {}
        student_id = str(data.get("studentId") or "").strip().upper()
        store_id = str(data.get("storeId") or "").strip()
        comment = str(data.get("comment") or "").strip()
        try:
            stars = int(data.get("stars", 5))
        except (TypeError, ValueError):
            stars = 5
        stars = max(1, min(5, stars))

        if not STUDENT_ID_PATTERN.match(student_id):
            return jsonify({"error": "無效的學生學號"}), 400
        if not comment:
            return jsonify({"error": "請輸入評價內容"}), 400
        if not db.session.get(Store, store_id):
            return jsonify({"error": "找不到指定店家"}), 404

        rev = Review(
            id=f"rev-{uuid.uuid4().hex[:10]}",
            store_id=store_id,
            student_id=student_id,
            stars=stars,
            comment=comment,
            created_at_label=f"今天 {datetime.now().strftime('%H:%M')}",
            vendor_reply="",
        )
        db.session.add(rev)
        db.session.commit()

        return jsonify({"review": rev.to_dict(), "state": _build_state_payload(student_id)}), 201

    @app.route("/api/vendor/status", methods=["PATCH"])
    def api_vendor_update_status() -> Any:
        data = request.get_json(silent=True) or {}
        store_id = str(data.get("storeId") or "").strip()
        store = db.session.get(Store, store_id)
        if not store:
            return jsonify({"error": "找不到指定店家"}), 404

        if "status" in data:
            if data["status"] not in VALID_STATUSES:
                return jsonify({"error": "無效的營業狀態"}), 400
            store.status = data["status"]
        if "holidayOpen" in data:
            store.holiday_open = bool(data["holidayOpen"])
        if "crowd" in data:
            if data["crowd"] not in VALID_CROWDS:
                return jsonify({"error": "無效的排隊狀況"}), 400
            store.crowd = data["crowd"]

        db.session.commit()
        return jsonify({"store": store.to_dict(), "state": _build_state_payload()}), 200

    @app.route("/api/vendor/orders/<order_id>/status", methods=["PATCH"])
    def api_vendor_update_order_status(order_id: str) -> Any:
        data = request.get_json(silent=True) or {}
        store_id = str(data.get("storeId") or "").strip()
        next_status = str(data.get("status") or "").strip()

        if next_status not in VALID_ORDER_STATUSES:
            return jsonify({"error": "無效的餐點進度狀態"}), 400

        store = db.session.get(Store, store_id)
        order = Order.query.filter_by(id=order_id, store_id=store_id, is_historical=False).first()
        if not store or not order:
            return jsonify({"error": "找不到指定訂單"}), 404

        now_time = datetime.now().strftime("%H:%M")
        _apply_order_status(order, store, next_status, now_time)
        db.session.commit()

        active_seqs = _build_active_order_index({store.id: store})
        queue_ahead, est_wait = _calc_order_progress_metrics(order, store, active_seqs)
        return (
            jsonify(
                {
                    "order": order.to_queue_dict(queue_ahead=queue_ahead, estimated_wait=est_wait),
                    "state": _build_state_payload(),
                }
            ),
            200,
        )

    @app.route("/api/vendor/orders/<order_id>/complete", methods=["POST"])
    def api_vendor_complete_order(order_id: str) -> Any:
        data = request.get_json(silent=True) or {}
        store_id = str(data.get("storeId") or "").strip()
        store = db.session.get(Store, store_id)
        order = Order.query.filter_by(id=order_id, store_id=store_id, is_historical=False).first()
        if not store or not order:
            return jsonify({"error": "找不到指定訂單"}), 404

        if order.status in ACTIVE_ORDER_STATUSES or not order.completed:
            _apply_order_status(order, store, "ready", datetime.now().strftime("%H:%M"))
            db.session.commit()

        return jsonify({"order": order.to_queue_dict(), "state": _build_state_payload()}), 200

    @app.route("/api/vendor/orders/complete-all", methods=["POST"])
    def api_vendor_complete_all_orders() -> Any:
        data = request.get_json(silent=True) or {}
        store_id = str(data.get("storeId") or "").strip()
        store = db.session.get(Store, store_id)
        if not store:
            return jsonify({"error": "找不到指定店家"}), 404

        now_time = datetime.now().strftime("%H:%M")
        Order.query.filter_by(store_id=store_id, is_historical=False, completed=False).update(
            {"completed": True, "status": "ready", "status_time": now_time}
        )
        store.active_orders = 0
        db.session.commit()
        return jsonify({"state": _build_state_payload()}), 200

    @app.route("/api/vendor/dishes", methods=["POST"])
    def api_vendor_add_dish() -> Any:
        data = request.get_json(silent=True) or {}
        store_id = str(data.get("storeId") or "").strip()
        name = str(data.get("name") or "").strip()
        category = str(data.get("category") or "飯類").strip()

        store = db.session.get(Store, store_id)
        if not store:
            return jsonify({"error": "找不到指定店家"}), 404

        try:
            price = int(data.get("price", 0))
            kcal = max(0, int(data.get("kcal", 0)))
            protein = max(0, int(data.get("protein", 0)))
        except (TypeError, ValueError):
            return jsonify({"error": "價格與營養數值必須為整數"}), 400

        if not name or price <= 0:
            return jsonify({"error": "請提供有效品項名稱與價格"}), 400

        min_sort = db.session.query(db.func.min(Dish.sort_order)).scalar() or 1
        dish = Dish(
            id=f"{store.id}-custom-{uuid.uuid4().hex[:8]}",
            store_id=store.id,
            name=name,
            category=category,
            price=price,
            kcal=kcal,
            protein=protein,
            vegetarian=bool(data.get("vegetarian", False)),
            muslim_friendly=bool(data.get("muslimFriendly", False)),
            sold_out=False,
            note=str(data.get("note") or "店家新上架品項"),
            sort_order=min_sort - 1,
        )
        db.session.add(dish)
        db.session.commit()
        return jsonify({"dish": dish.to_dict(), "state": _build_state_payload()}), 201

    @app.route("/api/vendor/dishes/<dish_id>/toggle-soldout", methods=["POST"])
    def api_vendor_toggle_soldout(dish_id: str) -> Any:
        data = request.get_json(silent=True) or {}
        store_id = str(data.get("storeId") or "").strip()
        dish = Dish.query.filter_by(id=dish_id, store_id=store_id).first()
        if not dish:
            return jsonify({"error": "找不到指定餐點"}), 404

        dish.sold_out = not dish.sold_out
        db.session.commit()
        return jsonify({"dish": dish.to_dict(), "state": _build_state_payload()}), 200

    @app.route("/api/vendor/reviews/<review_id>/reply", methods=["PATCH"])
    def api_vendor_reply_review(review_id: str) -> Any:
        data = request.get_json(silent=True) or {}
        store_id = str(data.get("storeId") or "").strip()
        reply_text = str(data.get("vendorReply") or "").strip()
        if not reply_text:
            return jsonify({"error": "請輸入官方回覆內容"}), 400

        rev = Review.query.filter_by(id=review_id, store_id=store_id).first()
        if not rev:
            return jsonify({"error": "找不到指定評價"}), 404

        rev.vendor_reply = reply_text
        db.session.commit()
        return jsonify({"review": rev.to_dict(), "state": _build_state_payload()}), 200

    @app.route("/api/reset", methods=["POST"])
    def api_reset_data() -> Any:
        _reset_database()
        student_id = (request.args.get("student_id") or "").strip().upper() or None
        if student_id and not STUDENT_ID_PATTERN.match(student_id):
            student_id = None
        return jsonify({"state": _build_state_payload(student_id)}), 200

    return app


if __name__ == "__main__":
    application = create_app()
    application.run(host="127.0.0.1", port=5000, debug=True)
