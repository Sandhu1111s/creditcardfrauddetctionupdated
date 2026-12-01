import csv
import logging
import math
import os
import re
import secrets
from io import StringIO
from datetime import datetime, timedelta, timezone
from functools import wraps
from pathlib import Path

import joblib
import pandas as pd
from flask import Flask, Response, jsonify, request, session, send_from_directory
from flask_cors import CORS
from flask_limiter import Limiter
from flask_limiter.util import get_remote_address
from flask_migrate import Migrate
from sqlalchemy import func, or_
from sqlalchemy.exc import IntegrityError
from werkzeug.middleware.proxy_fix import ProxyFix
from werkzeug.security import check_password_hash, generate_password_hash


from models import PredictionDetail, Transaction, User, db


MODEL_DIR = Path(__file__).resolve().parent
MODEL = joblib.load(MODEL_DIR / "best_fraud_model.joblib")
SCALER = joblib.load(MODEL_DIR / "scaler.joblib")
FEATURE_NAMES = joblib.load(MODEL_DIR / "feature_names.joblib")
MODEL_NAME = "Random Forest"
MODEL_VERSION = os.getenv("MODEL_VERSION", "1")
FEATURE_FIELDS = (
    "transaction_amount",
    "transaction_hour",
    "transaction_frequency_24h",
    "avg_transaction_amount_30d",
    "amount_deviation",
    "distance_from_home_km",
    "previous_fraud_count",
    "account_age_days",
    "merchant_risk_score",
    "international_transaction",
    "card_present",
    "otp_verified",
    "billing_shipping_match",
    "device_trusted",
    "merchant_category",
    "merchant_city",
    "transaction_channel",
    "payment_method",
    "card_type",
    "device_type",
)
CATEGORIES = {
    "merchant_category": {
        "Travel", "Fashion", "Utilities", "E-commerce", "Entertainment",
        "Restaurant", "Fuel", "Grocery", "Electronics", "Healthcare", "nan",
    },
    "merchant_city": {
        "Mumbai", "Lucknow", "Hyderabad", "Jaipur", "Pune", "Bengaluru",
        "Delhi", "Ahmedabad", "Kolkata", "Chennai",
    },
    "transaction_channel": {"Online", "POS", "ATM", "Mobile App"},
    "payment_method": {"Credit Card", "Debit Card"},
    "card_type": {"Visa", "RuPay", "Mastercard", "Amex"},
    "device_type": {"macOS", "iPhone", "Android", "Windows", "POS Terminal"},
}
NUMERIC_RANGES = {
    "transaction_amount": (0, 100000000),
    "transaction_hour": (0, 23),
    "transaction_frequency_24h": (0, 100000),
    "avg_transaction_amount_30d": (0, 100000000),
    "amount_deviation": (-100000000, 100000000),
    "distance_from_home_km": (0, 1000000),
    "previous_fraud_count": (0, 100000),
    "account_age_days": (0, 100000),
    "merchant_risk_score": (0, 100),
}
BOOLEAN_FIELDS = (
    "international_transaction",
    "card_present",
    "otp_verified",
    "billing_shipping_match",
    "device_trusted",
)
EMAIL_PATTERN = re.compile(r"^[^@\s]{1,64}@[^@\s.]+(?:\.[^@\s.]+)+$")


def _is_production():
    return os.getenv("APP_ENV") == "production" or os.getenv("RENDER") == "true"


def _database_url():
    url = os.getenv("DATABASE_URL")
    if not url:
        if _is_production():
            raise RuntimeError("DATABASE_URL must be configured in production.")
        return "sqlite:///fraud_detection.db"
    if url.startswith("postgres://"):
        return url.replace("postgres://", "postgresql+psycopg://", 1)
    if url.startswith("postgresql://"):
        return url.replace("postgresql://", "postgresql+psycopg://", 1)
    return url


def create_app(test_config=None):
    app = Flask(__name__)
    is_production = _is_production()
    app.config.update(
        SECRET_KEY=os.getenv("SECRET_KEY") or (
            None if is_production else "local-development-only-change-me"
        ),
        SQLALCHEMY_DATABASE_URI=_database_url(),
        SQLALCHEMY_TRACK_MODIFICATIONS=False,
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SECURE=os.getenv("COOKIE_SECURE", str(is_production)).lower() == "true",
        SESSION_COOKIE_SAMESITE=os.getenv(
            "COOKIE_SAMESITE", "None" if is_production else "Lax"
        ),
        PERMANENT_SESSION_LIFETIME=60 * 60 * 24 * 7,
        MAX_CONTENT_LENGTH=16 * 1024,
        FRAUD_THRESHOLD=float(os.getenv("FRAUD_THRESHOLD", "0.5")),
    )
    if test_config:
        app.config.update(test_config)
    if not app.config.get("SECRET_KEY"):
        raise RuntimeError("SECRET_KEY must be configured.")
    if app.config["SESSION_COOKIE_SAMESITE"] not in {"Lax", "Strict", "None"}:
        raise RuntimeError("COOKIE_SAMESITE must be Lax, Strict, or None.")
    if not 0 <= app.config["FRAUD_THRESHOLD"] <= 1:
        raise RuntimeError("FRAUD_THRESHOLD must be between 0 and 1.")

    db.init_app(app)
    Migrate(app, db)
    if is_production:
        app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1)
    origins = [
        origin.strip().rstrip("/")
        for origin in os.getenv("CORS_ORIGINS", "http://localhost:3000,http://127.0.0.1:3000,http://localhost:5500,http://127.0.0.1:5500").split(",")
        if origin.strip()
    ]
    if is_production or app.config.get("TESTING"):
        cors_origins = origins
    else:
        cors_origins = [
            re.compile(r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$"),
            "null",
        ] + origins
    CORS(app, resources={r"/api/*": {"origins": cors_origins}}, supports_credentials=True)

    if not is_production and not app.config.get("TESTING"):
        with app.app_context():
            db.create_all()
            if User.query.count() == 0:
                demo_user = User(
                    name="Demo Analyst",
                    email="demo@fraudshield.io",
                    password_hash=generate_password_hash("DemoPassword123!"),
                    role="user",
                )
                admin_user = User(
                    name="Admin User",
                    email="admin@fraudshield.io",
                    password_hash=generate_password_hash("AdminPassword123!"),
                    role="admin",
                )
                db.session.add_all([demo_user, admin_user])
                db.session.commit()

    test_dir = Path(__file__).resolve().parent.parent / "test"
    if test_dir.exists() and not app.config.get("TESTING"):
        @app.route("/")
        def serve_index():
            return send_from_directory(test_dir, "index.html")

        @app.route("/<path:path>")
        def serve_static(path):
            file_target = test_dir / path
            if file_target.is_file():
                return send_from_directory(test_dir, path)
            return send_from_directory(test_dir, "index.html")
    limiter = Limiter(
        get_remote_address,
        app=app,
        default_limits=[],
        storage_uri=os.getenv("RATE_LIMIT_STORAGE_URI", "memory://"),
    )
    app.extensions["limiter"] = limiter
    app.logger.setLevel(logging.INFO)

    @app.before_request
    def enforce_csrf():
        if request.method not in {"GET", "HEAD", "OPTIONS"} and request.path.startswith("/api/"):
            expected = session.get("csrf_token")
            supplied = request.headers.get("X-CSRF-Token", "")
            if not expected or not secrets.compare_digest(expected, supplied):
                return jsonify(error="CSRF token missing or invalid."), 403

    def api_error(message, status):
        return jsonify(error=message), status

    def login_required(view):
        @wraps(view)
        def wrapped(*args, **kwargs):
            user_id = session.get("user_id")
            if not user_id:
                return api_error("Authentication required.", 401)
            user = db.session.get(User, user_id)
            if user is None or not user.is_active:
                session.clear()
                return api_error("Authentication required.", 401)
            request.current_user = user
            return view(*args, **kwargs)
        return wrapped

    def admin_required(view):
        @wraps(view)
        @login_required
        def wrapped(*args, **kwargs):
            if request.current_user.role != "admin":
                return api_error("Administrator access required.", 403)
            return view(*args, **kwargs)
        return wrapped

    def safe_user(user):
        return {
            "id": user.id,
            "name": user.name,
            "email": user.email,
            "role": user.role,
            "is_active": user.is_active,
            "created_at": user.created_at.isoformat(),
        }

    def parse_transaction(data):
        if not isinstance(data, dict):
            raise ValueError("A JSON object is required.")
        if set(data) != set(FEATURE_FIELDS):
            raise ValueError("Provide every supported transaction feature and no additional fields.")
        values = {}
        for field, (minimum, maximum) in NUMERIC_RANGES.items():
            raw = data[field]
            if isinstance(raw, bool):
                raise ValueError(f"{field} must be a number.")
            try:
                value = float(raw)
            except (TypeError, ValueError):
                raise ValueError(f"{field} must be a number.") from None
            if not math.isfinite(value) or not minimum <= value <= maximum:
                raise ValueError(f"{field} must be between {minimum} and {maximum}.")
            if field in {"transaction_hour", "transaction_frequency_24h", "previous_fraud_count", "account_age_days"} and not value.is_integer():
                raise ValueError(f"{field} must be a whole number.")
            values[field] = int(value) if value.is_integer() else value
        for field in BOOLEAN_FIELDS:
            value = data[field]
            if value not in (0, 1, False, True):
                raise ValueError(f"{field} must be 0 or 1.")
            values[field] = int(value)
        for field, allowed in CATEGORIES.items():
            value = data[field]
            if not isinstance(value, str) or value not in allowed:
                raise ValueError(f"{field} is not a supported value.")
            values[field] = value
        return values

    def transaction_json(tx):
        details = tx.prediction_details
        return {
            "id": tx.id,
            "transaction_id": f"TXN-{tx.id:08d}",
            "user_id": tx.user_id,
            "amount": tx.amount,
            "transaction_time": tx.transaction_time.isoformat(),
            "prediction": tx.prediction,
            "result": "Fraudulent" if tx.prediction == 1 else "Legitimate",
            "fraud_probability": tx.fraud_probability,
            "status": tx.status,
            "created_at": tx.created_at.isoformat(),
            "features": tx.features,
            "model_name": details.model_name if details else MODEL_NAME,
            "model_version": details.model_version if details else MODEL_VERSION,
            "threshold": details.threshold if details else app.config["FRAUD_THRESHOLD"],
            "prediction_timestamp": details.prediction_timestamp.isoformat() if details else None,
        }

    @app.get("/api/health")
    def health():
        return jsonify(status="ok")

    @app.get("/api/csrf-token")
    def csrf_token():
        if "csrf_token" not in session:
            session["csrf_token"] = secrets.token_urlsafe(32)
        session.permanent = True
        response = jsonify(csrf_token=session["csrf_token"])
        response.headers["Cache-Control"] = "no-store"
        return response

    @app.post("/api/auth/signup")
    @limiter.limit("5 per hour")
    def signup():
        data = request.get_json(silent=True) or {}
        name = data.get("name")
        email = data.get("email")
        password = data.get("password")
        if not isinstance(name, str) or not name.strip() or len(name.strip()) > 120:
            return api_error("Enter a name of 1 to 120 characters.", 400)
        if not isinstance(email, str) or len(email) > 254 or not EMAIL_PATTERN.fullmatch(email.strip()):
            return api_error("Enter a valid email address.", 400)
        if not isinstance(password, str) or len(password) < 12 or len(password) > 128:
            return api_error("Password must be between 12 and 128 characters.", 400)
        if not any(char.islower() for char in password) or not any(char.isupper() for char in password) or not any(char.isdigit() for char in password):
            return api_error("Password must include lowercase, uppercase, and numeric characters.", 400)
        normalized_email = email.strip().lower()
        if User.query.filter_by(email=normalized_email).first():
            return api_error("An account with that email already exists.", 409)
        user = User(name=name.strip(), email=normalized_email, password_hash=generate_password_hash(password))
        db.session.add(user)
        try:
            db.session.commit()
        except IntegrityError:
            db.session.rollback()
            return api_error("An account with that email already exists.", 409)
        except Exception:
            db.session.rollback()
            app.logger.exception("Unable to create user.")
            return api_error("Account could not be created.", 500)
        session.clear()
        session["user_id"] = user.id
        session["csrf_token"] = secrets.token_urlsafe(32)
        session.permanent = True
        return jsonify(user=safe_user(user)), 201

    @app.post("/api/auth/login")
    @limiter.limit("10 per minute")
    def login():
        data = request.get_json(silent=True) or {}
        email = data.get("email")
        password = data.get("password")
        if not isinstance(email, str) or not isinstance(password, str):
            return api_error("Email and password are required.", 400)
        user = User.query.filter_by(email=email.strip().lower()).first()
        if not user or not user.is_active or not check_password_hash(user.password_hash, password):
            return api_error("Incorrect email or password.", 401)
        session.clear()
        session["user_id"] = user.id
        session["csrf_token"] = secrets.token_urlsafe(32)
        session.permanent = True
        return jsonify(user=safe_user(user))

    @app.post("/api/auth/logout")
    @login_required
    def logout():
        session.clear()
        return jsonify(message="Signed out.")

    @app.get("/api/auth/me")
    @login_required
    def me():
        return jsonify(user=safe_user(request.current_user))

    @app.patch("/api/profile")
    @login_required
    def update_profile():
        data = request.get_json(silent=True) or {}
        user = request.current_user
        if "name" in data:
            name = data["name"]
            if not isinstance(name, str) or not name.strip() or len(name.strip()) > 120:
                return api_error("Enter a name of 1 to 120 characters.", 400)
            user.name = name.strip()
        if "password" in data:
            password = data["password"]
            if not isinstance(password, str) or len(password) < 12 or len(password) > 128:
                return api_error("Password must be between 12 and 128 characters.", 400)
            if not any(char.islower() for char in password) or not any(char.isupper() for char in password) or not any(char.isdigit() for char in password):
                return api_error("Password must include lowercase, uppercase, and numeric characters.", 400)
            user.password_hash = generate_password_hash(password)
        if not {"name", "password"} & data.keys():
            return api_error("Provide a profile field to update.", 400)
        db.session.commit()
        return jsonify(user=safe_user(user))

    @app.post("/api/predict")
    @login_required
    @limiter.limit("30 per minute")
    def predict():
        try:
            features = parse_transaction(request.get_json(silent=True))
        except ValueError as error:
            return api_error(str(error), 400)
        frame = pd.DataFrame([{
            field: features[field]
            for field in (*NUMERIC_RANGES, *BOOLEAN_FIELDS)
        }])
        for field in CATEGORIES:
            column = f"{field}_{features[field]}"
            if column in FEATURE_NAMES:
                frame[column] = 1
        frame = frame.reindex(columns=FEATURE_NAMES, fill_value=0)
        scaled = SCALER.transform(frame)
        classes = list(MODEL.classes_)
        if not callable(getattr(MODEL, "predict_proba", None)) or 1 not in classes:
            app.logger.error("Configured model does not provide fraud-class probabilities.")
            return api_error("The configured model cannot provide fraud probabilities.", 503)
        probability = float(MODEL.predict_proba(scaled)[0][classes.index(1)])
        threshold = app.config["FRAUD_THRESHOLD"]
        prediction = int(probability >= threshold)
        now = datetime.now(timezone.utc)
        tx = Transaction(
            user_id=request.current_user.id,
            amount=features["transaction_amount"],
            transaction_time=now,
            prediction=prediction,
            fraud_probability=probability,
            status="fraud" if prediction else "legitimate",
            features=features,
        )
        tx.prediction_details = PredictionDetail(
            model_name=MODEL_NAME,
            model_version=MODEL_VERSION,
            threshold=threshold,
            prediction_timestamp=now,
        )
        db.session.add(tx)
        try:
            db.session.commit()
        except Exception:
            db.session.rollback()
            app.logger.exception("Unable to save prediction transaction.")
            return api_error("Prediction was made but could not be saved. Please retry.", 500)
        return jsonify(transaction=transaction_json(tx)), 201

    @app.get("/api/dashboard")
    @login_required
    def dashboard():
        user_id = request.current_user.id
        base = Transaction.query.filter_by(user_id=user_id)
        total = base.count()
        fraud = base.filter_by(prediction=1).count()
        if db.engine.dialect.name == "sqlite":
            month_expression = func.strftime("%Y-%m", Transaction.transaction_time)
        else:
            month_expression = func.date_trunc("month", Transaction.transaction_time)
        month_rows = (
            db.session.query(
                month_expression.label("month"),
                func.count(Transaction.id).label("total"),
            )
            .filter(Transaction.user_id == user_id)
            .group_by("month")
            .order_by("month")
            .all()
        )
        recent = base.order_by(Transaction.created_at.desc()).limit(8).all()
        return jsonify(
            total_transactions=total,
            fraud_transactions=fraud,
            legitimate_transactions=total - fraud,
            fraud_rate=round((fraud / total * 100) if total else 0, 2),
            monthly=[{"month": str(row.month)[:7], "total": row.total} for row in month_rows],
            recent=[transaction_json(tx) for tx in recent],
        )

    @app.get("/api/transactions")
    @login_required
    def transactions():
        query = Transaction.query.filter_by(user_id=request.current_user.id)
        prediction = request.args.get("prediction")
        if prediction in {"0", "1"}:
            query = query.filter_by(prediction=int(prediction))
        elif prediction:
            return api_error("prediction must be 0 or 1.", 400)
        date_from = request.args.get("from")
        date_to = request.args.get("to")
        try:
            if date_from:
                query = query.filter(Transaction.transaction_time >= datetime.fromisoformat(date_from).replace(tzinfo=timezone.utc))
            if date_to:
                query = query.filter(Transaction.transaction_time < datetime.fromisoformat(date_to).replace(tzinfo=timezone.utc).replace(hour=0, minute=0, second=0) + timedelta(days=1))
        except ValueError:
            return api_error("Dates must use YYYY-MM-DD format.", 400)
        search = request.args.get("search", "").strip()
        if search:
            if len(search) > 80:
                return api_error("Search text is too long.", 400)
            try:
                search_id = int(search.removeprefix("TXN-"))
                query = query.filter(Transaction.id == search_id)
            except ValueError:
                query = query.filter(Transaction.features["merchant_city"].as_string().ilike(f"%{search}%"))
        try:
            page = max(1, int(request.args.get("page", "1")))
            per_page = min(100, max(1, int(request.args.get("per_page", "10"))))
        except ValueError:
            return api_error("page and per_page must be integers.", 400)
        total = query.count()
        rows = query.order_by(Transaction.created_at.desc()).offset((page - 1) * per_page).limit(per_page).all()
        return jsonify(
            transactions=[transaction_json(tx) for tx in rows],
            page=page,
            per_page=per_page,
            total=total,
            pages=(total + per_page - 1) // per_page,
        )

    @app.get("/api/transactions/export.csv")
    @login_required
    def export_transactions():
        query = Transaction.query.filter_by(user_id=request.current_user.id)
        output = StringIO()
        writer = csv.writer(output)
        headers = [
            "transaction_id", "transaction_time", "amount", "prediction",
            "fraud_probability", "model_name", "model_version", "threshold",
            *FEATURE_FIELDS,
        ]
        writer.writerow(headers)
        for tx in query.order_by(Transaction.created_at.desc()).yield_per(500):
            details = tx.prediction_details
            row = [
                f"TXN-{tx.id:08d}",
                tx.transaction_time.isoformat(),
                tx.amount,
                tx.prediction,
                tx.fraud_probability,
                details.model_name if details else MODEL_NAME,
                details.model_version if details else MODEL_VERSION,
                details.threshold if details else app.config["FRAUD_THRESHOLD"],
            ]
            row.extend(tx.features.get(field, "") for field in FEATURE_FIELDS)
            writer.writerow(row)
        return Response(
            output.getvalue(),
            mimetype="text/csv",
            headers={"Content-Disposition": "attachment; filename=my_fraud_transactions.csv"},
        )

    @app.get("/api/transactions/<int:transaction_id>")
    @login_required
    def transaction_detail(transaction_id):
        tx = Transaction.query.filter_by(
            id=transaction_id, user_id=request.current_user.id
        ).first()
        if tx is None:
            return api_error("Transaction not found.", 404)
        return jsonify(transaction=transaction_json(tx))

    @app.get("/api/admin/summary")
    @admin_required
    def admin_summary():
        total_users = User.query.count()
        total_transactions = Transaction.query.count()
        fraud = Transaction.query.filter_by(prediction=1).count()
        return jsonify(
            total_users=total_users,
            active_users=User.query.filter_by(is_active=True).count(),
            total_transactions=total_transactions,
            fraud_transactions=fraud,
            legitimate_transactions=total_transactions - fraud,
            fraud_rate=round((fraud / total_transactions * 100) if total_transactions else 0, 2),
        )

    @app.get("/api/admin/users")
    @admin_required
    def admin_users():
        search = request.args.get("search", "").strip()
        query = User.query
        if search:
            if len(search) > 100:
                return api_error("Search text is too long.", 400)
            query = query.filter(or_(User.name.ilike(f"%{search}%"), User.email.ilike(f"%{search}%")))
        users = query.order_by(User.created_at.desc()).limit(200).all()
        return jsonify(users=[safe_user(user) for user in users])

    @app.patch("/api/admin/users/<int:user_id>")
    @admin_required
    def admin_update_user(user_id):
        user = db.session.get(User, user_id)
        if user is None:
            return api_error("User not found.", 404)
        data = request.get_json(silent=True) or {}
        if set(data) != {"is_active"} or not isinstance(data["is_active"], bool):
            return api_error("Provide is_active as a boolean.", 400)
        if user.id == request.current_user.id and not data["is_active"]:
            return api_error("You cannot deactivate your own account.", 400)
        user.is_active = data["is_active"]
        db.session.commit()
        return jsonify(user=safe_user(user))

    @app.get("/api/admin/transactions")
    @admin_required
    def admin_transactions():
        query = Transaction.query
        prediction = request.args.get("prediction")
        if prediction in {"0", "1"}:
            query = query.filter_by(prediction=int(prediction))
        elif prediction:
            return api_error("prediction must be 0 or 1.", 400)
        try:
            page = max(1, int(request.args.get("page", "1")))
            per_page = min(100, max(1, int(request.args.get("per_page", "25"))))
        except ValueError:
            return api_error("page and per_page must be integers.", 400)
        total = query.count()
        rows = query.order_by(Transaction.created_at.desc()).offset((page - 1) * per_page).limit(per_page).all()
        serialized = []
        for tx in rows:
            item = transaction_json(tx)
            item["user_email"] = tx.user.email
            serialized.append(item)
        return jsonify(
            transactions=serialized,
            page=page,
            per_page=per_page,
            total=total,
            pages=(total + per_page - 1) // per_page,
        )

    @app.errorhandler(413)
    def request_too_large(_error):
        return api_error("Request body is too large.", 413)

    return app


app = create_app()


@app.cli.command("create-admin")
def create_admin():
    """Create the initial admin account interactively."""
    import click

    name = click.prompt("Admin name")
    email = click.prompt("Admin email").strip().lower()
    password = click.prompt("Admin password (minimum 12 characters)", hide_input=True, confirmation_prompt=True)
    if not name.strip() or len(name.strip()) > 120 or not EMAIL_PATTERN.fullmatch(email):
        raise click.ClickException("Enter a valid name and email.")
    if len(password) < 12 or len(password) > 128 or not any(c.islower() for c in password) or not any(c.isupper() for c in password) or not any(c.isdigit() for c in password):
        raise click.ClickException("Password must be 12-128 characters and include upper/lowercase letters and a number.")
    if User.query.filter_by(email=email).first():
        raise click.ClickException("An account with that email already exists.")
    db.session.add(User(
        name=name.strip(),
        email=email,
        password_hash=generate_password_hash(password),
        role="admin",
    ))
    db.session.commit()
    click.echo("Admin account created.")


if __name__ == "__main__":
    port = int(os.getenv("PORT", 5000))
    app.run(host="0.0.0.0", port=port, debug=os.getenv("APP_ENV") != "production")
