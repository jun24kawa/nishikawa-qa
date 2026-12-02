// Gmail API（HTTPS）で確認メールを送る。
// 2026-12-03 新設：SendGrid の無料試用が 11/16 に終わり、Render 経由の送信が止まったため。
// 送信権限（gmail.send）だけを与えた OAuth アプリの更新トークンを使う。
//
// 必要な設定（Cloudflare Pages → Settings → Variables and secrets）：
//   GMAIL_CLIENT_ID / GMAIL_CLIENT_SECRET / GMAIL_REFRESH_TOKEN … Secret
//   GMAIL_FROM … 送信元（認可した Gmail アカウント本人）

function utf8B64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function wrap76(s) {
  return s.replace(/(.{76})/g, "$1\r\n");
}

function encWord(s) {
  return `=?UTF-8?B?${utf8B64(s)}?=`;
}

export function gmailConfigured(env) {
  return !!(env.GMAIL_CLIENT_ID && env.GMAIL_CLIENT_SECRET && env.GMAIL_REFRESH_TOKEN && env.GMAIL_FROM);
}

async function accessToken(env) {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.GMAIL_CLIENT_ID,
      client_secret: env.GMAIL_CLIENT_SECRET,
      refresh_token: env.GMAIL_REFRESH_TOKEN,
      grant_type: "refresh_token",
    }),
  });
  if (!res.ok) throw new Error(`token ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return (await res.json()).access_token;
}

export async function sendGmail(env, to, subject, text, html) {
  const boundary = "b" + crypto.randomUUID().replace(/-/g, "");
  const lines = [
    `From: ${encWord("西川純の質問応答システム")} <${env.GMAIL_FROM}>`,
    `To: ${to}`,
    `Subject: ${encWord(subject)}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    wrap76(utf8B64(text)),
  ];
  if (html) {
    lines.push(
      `--${boundary}`,
      'Content-Type: text/html; charset="UTF-8"',
      "Content-Transfer-Encoding: base64",
      "",
      wrap76(utf8B64(html)),
    );
  }
  lines.push(`--${boundary}--`, "");
  const raw = btoa(lines.join("\r\n")).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

  const token = await accessToken(env);
  const res = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ raw }),
  });
  if (!res.ok) throw new Error(`gmail send ${res.status}: ${(await res.text()).slice(0, 300)}`);
}

export function verificationMail(yesUrl, noUrl) {
  const text = `今、あなたはオンラインゼミ生にのみ公開されている質問応答システムにアクセスしましたか？
回答の上、このメールは廃棄しても結構です。

はい：${yesUrl}

いいえ：${noUrl}
`;
  const html = `<div style="font-family:'Hiragino Mincho ProN','Yu Mincho',serif;color:#1b1b1b;
            line-height:1.9;max-width:32em;margin:0 auto;padding:1.5rem;">
  <p>今、あなたはオンラインゼミ生にのみ公開されている質問応答システムにアクセスしましたか？<br>
  回答の上、このメールは廃棄しても結構です。</p>
  <p style="margin:2rem 0;">
    <a href="${yesUrl}"
       style="display:inline-block;padding:.7rem 1.6rem;margin-right:1rem;
              background:#8a4b2f;color:#fff;text-decoration:none;border-radius:6px;">はい</a>
    <a href="${noUrl}"
       style="display:inline-block;padding:.7rem 1.6rem;
              background:#e2e0da;color:#1b1b1b;text-decoration:none;border-radius:6px;">いいえ</a>
  </p>
</div>
`;
  return { text, html };
}
