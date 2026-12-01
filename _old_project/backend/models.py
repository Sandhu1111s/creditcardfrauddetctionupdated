from datetime import datetime, timezone

from flask_sqlalchemy import SQLAlchemy
from sqlalchemy import CheckConstraint, Index, UniqueConstraint
from sqlalchemy.orm import relationship


db = SQLAlchemy()


def utc_now():
    return datetime.now(timezone.utc)


class User(db.Model):
    __tablename__ = "users"
    __table_args__ = (
        CheckConstraint("role IN ('user', 'admin')", name="ck_users_role"),
        Index("ix_users_created_at", "created_at"),
    )

    id = db.Column(db.Integer, primary_key=True)
    name = db.Column(db.String(120), nullable=False)
    email = db.Column(db.String(254), nullable=False, unique=True, index=True)
    password_hash = db.Column(db.String(255), nullable=False)
    role = db.Column(db.String(20), nullable=False, default="user")
    is_active = db.Column(db.Boolean, nullable=False, default=True)
    created_at = db.Column(db.DateTime(timezone=True), nullable=False, default=utc_now)

    transactions = relationship(
        "Transaction", back_populates="user", cascade="all, delete-orphan"
    )


class Transaction(db.Model):
    __tablename__ = "transactions"
    __table_args__ = (
        CheckConstraint("prediction IN (0, 1)", name="ck_transactions_prediction"),
        CheckConstraint("fraud_probability >= 0 AND fraud_probability <= 1", name="ck_transactions_probability"),
        Index("ix_transactions_user_created", "user_id", "created_at"),
        Index("ix_transactions_user_prediction", "user_id", "prediction"),
    )

    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.Integer, db.ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    amount = db.Column(db.Float, nullable=False)
    transaction_time = db.Column(db.DateTime(timezone=True), nullable=False)
    prediction = db.Column(db.Integer, nullable=False)
    fraud_probability = db.Column(db.Float, nullable=False)
    status = db.Column(db.String(20), nullable=False)
    features = db.Column(db.JSON, nullable=False)
    created_at = db.Column(db.DateTime(timezone=True), nullable=False, default=utc_now)

    user = relationship("User", back_populates="transactions")
    prediction_details = relationship(
        "PredictionDetail",
        back_populates="transaction",
        uselist=False,
        cascade="all, delete-orphan",
    )


class PredictionDetail(db.Model):
    __tablename__ = "prediction_details"
    __table_args__ = (
        UniqueConstraint("transaction_id", name="uq_prediction_details_transaction"),
        Index("ix_prediction_details_model_version", "model_name", "model_version"),
    )

    id = db.Column(db.Integer, primary_key=True)
    transaction_id = db.Column(
        db.Integer,
        db.ForeignKey("transactions.id", ondelete="CASCADE"),
        nullable=False,
    )
    model_name = db.Column(db.String(100), nullable=False)
    model_version = db.Column(db.String(100), nullable=False)
    threshold = db.Column(db.Float, nullable=False)
    prediction_timestamp = db.Column(db.DateTime(timezone=True), nullable=False)

    transaction = relationship("Transaction", back_populates="prediction_details")
