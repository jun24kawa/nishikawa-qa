# -*- coding: utf-8 -*-
r"""
確認メールの送信（Gmail API、HTTPS経由）。

経緯：
  2026-09-17 Renderの無料プランがSMTPの出向ポートをブロックするため、SendGridのHTTP APIへ切り替えた。
  2026-12-03 SendGridの無料試用（60日）が11/16に終わり、確認メールが全員に届かなくなった。
             無料で続けられるGmail API（HTTPS・443番ポート）へ切り替えた。
             送信元は西川さんのGmail（jun24kawa@gmail.com）。送信権限（gmail.send）だけを与えたOAuthアプリを使う。

環境変数（Render）：
  GMAIL_CLIENT_ID / GMAIL_CLIENT_SECRET … Google CloudのOAuthクライアント（Desktop型）
  GMAIL_REFRESH_TOKEN                  … gmail.send の更新トークン（長期有効）
  GMAIL_FROM                           … 送信元アドレス（上の認可をしたGmailアカウントそのもの）
"""
import base64
import os
from email.header import Header
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from email.utils import formataddr

import httpx

TOKEN_URL = "https://oauth2.googleapis.com/token"
SEND_URL = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send"


def _access_token(client_id: str, client_secret: str, refresh_token: str) -> str:
    r = httpx.post(
        TOKEN_URL,
        data={
            "client_id": client_id,
            "client_secret": client_secret,
            "refresh_token": refresh_token,
            "grant_type": "refresh_token",
        },
        timeout=30,
    )
    if r.status_code != 200:
        raise RuntimeError(f"Googleのトークン取得失敗 {r.status_code}: {r.text[:300]}")
    return r.json()["access_token"]


def send_mail(to_addr: str, subject: str, body_text: str, body_html: str = "") -> None:
    cid = os.environ.get("GMAIL_CLIENT_ID", "").strip()
    secret = os.environ.get("GMAIL_CLIENT_SECRET", "").strip()
    refresh = os.environ.get("GMAIL_REFRESH_TOKEN", "").strip()
    from_addr = os.environ.get("GMAIL_FROM", "").strip()
    if not (cid and secret and refresh and from_addr):
        raise RuntimeError("GMAIL_CLIENT_ID / GMAIL_CLIENT_SECRET / GMAIL_REFRESH_TOKEN / GMAIL_FROM が設定されていません。")

    msg = MIMEMultipart("alternative")
    msg["To"] = to_addr
    msg["From"] = formataddr((str(Header("西川純の質問応答システム", "utf-8")), from_addr))
    msg["Subject"] = str(Header(subject, "utf-8"))
    msg.attach(MIMEText(body_text, "plain", "utf-8"))
    if body_html:
        msg.attach(MIMEText(body_html, "html", "utf-8"))
    raw = base64.urlsafe_b64encode(msg.as_bytes()).decode("ascii")

    token = _access_token(cid, secret, refresh)
    r = httpx.post(
        SEND_URL,
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
        json={"raw": raw},
        timeout=30,
    )
    if r.status_code >= 300:
        raise RuntimeError(f"Gmail API送信失敗 {r.status_code}: {r.text[:500]}")
