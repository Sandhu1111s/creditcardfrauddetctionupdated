import unittest

import pandas as pd
from werkzeug.security import check_password_hash, generate_password_hash

from app import (
    BOOLEAN_FIELDS,
    CATEGORIES,
    FEATURE_FIELDS,
    FEATURE_NAMES,
    MODEL,
    NUMERIC_RANGES,
    SCALER,
    create_app,
)
from models import Transaction, User, db


def valid_features():
    return {
        "transaction_amount": 1250.5,
        "transaction_hour": 14,
        "transaction_frequency_24h": 2,
        "avg_transaction_amount_30d": 1500,
        "amount_deviation": -249.5,
        "distance_from_home_km": 10,
        "previous_fraud_count": 0,
        "account_age_days": 30,
        "merchant_risk_score": 25,
        "international_transaction": 0,
        "card_present": 1,
        "otp_verified": 1,
        "billing_shipping_match": 1,
        "device_trusted": 1,
        "merchant_category": "Travel",
        "merchant_city": "Mumbai",
        "transaction_channel": "Online",
        "payment_method": "Credit Card",
        "card_type": "Visa",
        "device_type": "macOS",
    }


class FraudPlatformApiTests(unittest.TestCase):
    def setUp(self):
        self.app = create_app({
            "TESTING": True,
            "SECRET_KEY": "test-key-not-for-production",
            "SQLALCHEMY_DATABASE_URI": "sqlite://",
            "SESSION_COOKIE_SECURE": False,
            "SESSION_COOKIE_SAMESITE": "Lax",
            "RATELIMIT_ENABLED": False,
        })
        self.context = self.app.app_context()
        self.context.push()
        db.create_all()
        self.client = self.app.test_client()
        self.csrf = self.get_csrf(self.client)

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        self.context.pop()

    @staticmethod
    def get_csrf(client):
        return client.get("/api/csrf-token").get_json()["csrf_token"]

    @staticmethod
    def post_json(client, path, payload, token):
        return client.post(
            path,
            json=payload,
            headers={"X-CSRF-Token": token},
        )

    def signup(self, client, email):
        token = self.get_csrf(client)
        return self.post_json(client, "/api/auth/signup", {
            "name": "Test User",
            "email": email,
            "password": "SecurePassword123",
        }, token)

    def test_passwords_are_hashed_and_public_signup_cannot_assign_admin(self):
        response = self.post_json(self.client, "/api/auth/signup", {
            "name": "Test User",
            "email": "user@example.com",
            "password": "SecurePassword123",
            "role": "admin",
        }, self.csrf)
        self.assertEqual(response.status_code, 201)
        user = User.query.one()
        self.assertNotEqual(user.password_hash, "SecurePassword123")
        self.assertTrue(check_password_hash(user.password_hash, "SecurePassword123"))
        self.assertEqual(user.role, "user")

    def test_duplicate_email_is_rejected(self):
        self.assertEqual(self.signup(self.client, "user@example.com").status_code, 201)
        response = self.post_json(self.client, "/api/auth/signup", {
            "name": "Another User",
            "email": "USER@example.com",
            "password": "SecurePassword123",
        }, self.get_csrf(self.client))
        self.assertEqual(response.status_code, 409)

    def test_csrf_and_authentication_are_required(self):
        no_token = self.client.post("/api/auth/signup", json={
            "name": "Test User",
            "email": "user@example.com",
            "password": "SecurePassword123",
        })
        self.assertEqual(no_token.status_code, 403)
        self.assertEqual(self.client.get("/api/dashboard").status_code, 401)

    def test_prediction_persists_model_result_and_user_scoped_history(self):
        self.assertEqual(self.signup(self.client, "owner@example.com").status_code, 201)
        response = self.post_json(
            self.client, "/api/predict", valid_features(), self.get_csrf(self.client)
        )
        self.assertEqual(response.status_code, 201, response.get_json())
        transaction = response.get_json()["transaction"]
        self.assertEqual(transaction["features"], valid_features())
        self.assertGreaterEqual(transaction["fraud_probability"], 0)
        self.assertLessEqual(transaction["fraud_probability"], 1)
        model_frame = pd.DataFrame([{
            field: valid_features()[field]
            for field in (*NUMERIC_RANGES, *BOOLEAN_FIELDS)
        }])
        for field in CATEGORIES:
            column = f"{field}_{valid_features()[field]}"
            if column in FEATURE_NAMES:
                model_frame[column] = 1
        model_frame = model_frame.reindex(columns=FEATURE_NAMES, fill_value=0)
        scaled = SCALER.transform(model_frame)
        expected_probability = MODEL.predict_proba(scaled)[0][list(MODEL.classes_).index(1)]
        self.assertAlmostEqual(transaction["fraud_probability"], expected_probability)
        self.assertEqual(transaction["prediction"], int(expected_probability >= 0.5))
        self.assertEqual(Transaction.query.count(), 1)
        history = self.client.get(
            f"/api/transactions?search={transaction['transaction_id']}&per_page=1"
        )
        self.assertEqual(history.status_code, 200)
        self.assertEqual(history.get_json()["total"], 1)
        self.assertEqual(
            self.client.get("/api/transactions?from=1970-01-01&to=2099-12-31").get_json()["total"],
            1,
        )
        self.assertIn(
            "fraud_probability",
            self.client.get("/api/transactions/export.csv").get_data(as_text=True),
        )

        other_client = self.app.test_client()
        self.assertEqual(self.signup(other_client, "other@example.com").status_code, 201)
        self.assertEqual(other_client.get("/api/transactions").get_json()["total"], 0)
        self.assertEqual(
            other_client.get(f"/api/transactions/{transaction['id']}").status_code,
            404,
        )
        dashboard = self.client.get("/api/dashboard").get_json()
        self.assertEqual(dashboard["total_transactions"], 1)
        self.assertEqual(len(MODEL.classes_), 2)

    def test_input_validation_and_admin_guard(self):
        self.assertEqual(self.signup(self.client, "user@example.com").status_code, 201)
        bad = valid_features()
        bad["transaction_hour"] = 24
        response = self.post_json(
            self.client, "/api/predict", bad, self.get_csrf(self.client)
        )
        self.assertEqual(response.status_code, 400)
        self.assertEqual(self.client.get("/api/admin/summary").status_code, 403)
        self.assertEqual(len(FEATURE_FIELDS), len(valid_features()))

    def test_login_logout_and_inactive_accounts(self):
        self.assertEqual(self.signup(self.client, "user@example.com").status_code, 201)
        self.assertEqual(self.post_json(
            self.client,
            "/api/auth/logout",
            {},
            self.get_csrf(self.client),
        ).status_code, 200)
        self.assertEqual(self.client.get("/api/auth/me").status_code, 401)

        bad_login = self.post_json(self.client, "/api/auth/login", {
            "email": "user@example.com",
            "password": "WrongPassword123",
        }, self.get_csrf(self.client))
        self.assertEqual(bad_login.status_code, 401)
        login = self.post_json(self.client, "/api/auth/login", {
            "email": "USER@example.com",
            "password": "SecurePassword123",
        }, self.get_csrf(self.client))
        self.assertEqual(login.status_code, 200)

        user = User.query.one()
        user.is_active = False
        db.session.commit()
        self.assertEqual(self.client.get("/api/auth/me").status_code, 401)

    def test_admin_can_search_users_and_deactivate_accounts(self):
        self.assertEqual(self.signup(self.client, "user@example.com").status_code, 201)
        user = User.query.filter_by(email="user@example.com").one()
        admin = User(
            name="Admin",
            email="admin@example.com",
            password_hash=generate_password_hash("AdminPassword123"),
            role="admin",
        )
        db.session.add(admin)
        db.session.commit()

        admin_client = self.app.test_client()
        login = self.post_json(admin_client, "/api/auth/login", {
            "email": "admin@example.com",
            "password": "AdminPassword123",
        }, self.get_csrf(admin_client))
        self.assertEqual(login.status_code, 200)
        self.assertEqual(admin_client.get("/api/admin/summary").get_json()["total_users"], 2)
        self.assertEqual(
            len(admin_client.get("/api/admin/users?search=user%40example.com").get_json()["users"]),
            1,
        )
        update = admin_client.patch(
            f"/api/admin/users/{user.id}",
            json={"is_active": False},
            headers={"X-CSRF-Token": self.get_csrf(admin_client)},
        )
        self.assertEqual(update.status_code, 200)
        self.assertFalse(update.get_json()["user"]["is_active"])


if __name__ == "__main__":
    unittest.main()
