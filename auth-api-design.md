# 用户认证模块 API 设计

## 概述

基于 JWT 双 Token 机制的用户认证系统。Access Token 短期有效（15 分钟），Refresh Token 长期有效（7 天），在保证安全性的同时提供良好的用户体验。

技术栈：Python 3.12+ / FastAPI / PostgreSQL / bcrypt / PyJWT

---

## 接口列表

### 1. 用户注册

**POST** `/api/v1/auth/register`

用户创建新账号。用户名和邮箱均要求全局唯一，密码使用 bcrypt 哈希后存储。

**请求体：**

```json
{
  "username": "johndoe",
  "email": "john@example.com",
  "password": "StrongP@ss123"
}
```

**字段约束：**

| 字段       | 类型   | 约束                             |
| ---------- | ------ | -------------------------------- |
| `username` | string | 3-32 字符，仅允许字母数字下划线  |
| `email`    | string | 合法邮箱格式，最大 255 字符      |
| `password` | string | 8-128 字符，需包含字母和数字     |

**成功响应 `201 Created`：**

```json
{
  "code": 0,
  "message": "Registration successful",
  "data": {
    "id": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
    "username": "johndoe",
    "email": "john@example.com",
    "created_at": "2026-06-09T10:30:00Z"
  }
}
```

**错误响应 `409 Conflict`：**

```json
{
  "code": 40901,
  "message": "Username or email already exists",
  "data": null
}
```

**错误响应 `422 Unprocessable Entity`：**

```json
{
  "code": 42201,
  "message": "Validation failed",
  "data": {
    "errors": [
      { "field": "password", "message": "Password must contain at least one letter and one digit" }
    ]
  }
}
```

---

### 2. 用户登录

**POST** `/api/v1/auth/login`

用户凭用户名或邮箱 + 密码登录，成功后签发 Access Token 和 Refresh Token。

**请求体：**

```json
{
  "login": "johndoe",
  "password": "StrongP@ss123"
}
```

> `login` 字段同时支持用户名和邮箱，服务端根据是否包含 `@` 判断查询字段。

**成功响应 `200 OK`：**

```json
{
  "code": 0,
  "message": "Login successful",
  "data": {
    "user": {
      "id": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
      "username": "johndoe",
      "email": "john@example.com"
    },
    "tokens": {
      "access_token": "eyJhbGciOiJIUzI1NiIs...",
      "refresh_token": "eyJhbGciOiJIUzI1NiIs...",
      "token_type": "Bearer",
      "access_expires_in": 900,
      "refresh_expires_in": 604800
    }
  }
}
```

**错误响应 `401 Unauthorized`：**

```json
{
  "code": 40101,
  "message": "Invalid credentials",
  "data": null
}
```

> 注意：无论是用户名不存在还是密码错误，均返回相同错误信息，防止用户名枚举攻击。

---

### 3. Token 刷新

**POST** `/api/v1/auth/refresh`

使用有效的 Refresh Token 换取新的 Access Token。旧的 Refresh Token 被轮转（Rotation），即每次刷新都签发新的 Refresh Token 并使旧的失效。

**请求体：**

```json
{
  "refresh_token": "eyJhbGciOiJIUzI1NiIs..."
}
```

**成功响应 `200 OK`：**

```json
{
  "code": 0,
  "message": "Token refreshed",
  "data": {
    "access_token": "eyJhbGciOiJIUzI1NiIs...",
    "refresh_token": "eyJhbGciOiJIUzI1NiIs...",
    "token_type": "Bearer",
    "access_expires_in": 900,
    "refresh_expires_in": 604800
  }
}
```

**错误响应 `401 Unauthorized`：**

```json
{
  "code": 40102,
  "message": "Invalid or expired refresh token",
  "data": null
}
```

> ⚠️ **安全机制 — Token 轮转重用检测：** 如果一个已被轮转（reused）的 Refresh Token 再次被提交，系统将撤销该用户的所有 Refresh Token，强制重新登录。这可以防止窃取者和合法用户同时持有 Token 的竞争场景。

---

## 数据模型

### users 表

| 列名         | 类型         | 约束                        | 说明             |
| ------------ | ------------ | --------------------------- | ---------------- |
| `id`         | UUID         | PRIMARY KEY, DEFAULT gen_random_uuid() | 用户唯一 ID |
| `username`   | VARCHAR(32)  | UNIQUE, NOT NULL            | 用户名           |
| `email`      | VARCHAR(255) | UNIQUE, NOT NULL            | 邮箱             |
| `password_hash` | VARCHAR(128) | NOT NULL                 | bcrypt 哈希值    |
| `is_active`  | BOOLEAN      | DEFAULT true                | 账户是否启用     |
| `created_at` | TIMESTAMPTZ  | DEFAULT now()               | 创建时间         |
| `updated_at` | TIMESTAMPTZ  | DEFAULT now()               | 更新时间         |

### refresh_tokens 表

| 列名         | 类型         | 约束                        | 说明             |
| ------------ | ------------ | --------------------------- | ---------------- |
| `id`         | UUID         | PRIMARY KEY, DEFAULT gen_random_uuid() | Token 记录 ID |
| `user_id`    | UUID         | FK → users.id, NOT NULL     | 关联用户         |
| `token_hash` | VARCHAR(128) | NOT NULL                    | Token 的 SHA-256 哈希 |
| `expires_at` | TIMESTAMPTZ  | NOT NULL                    | 过期时间         |
| `created_at` | TIMESTAMPTZ  | DEFAULT now()               | 签发时间         |
| `revoked`    | BOOLEAN      | DEFAULT false               | 是否已撤销       |

> Refresh Token 本身使用 `secrets.token_urlsafe(64)` 生成，数据库中只存储其 SHA-256 哈希值，即使数据库泄露也无法逆向出原始 Token。

---

## 统一响应格式

所有接口遵循统一的 JSON 响应信封：

```json
{
  "code": 0,
  "message": "success",
  "data": { }
}
```

- `code = 0`：业务成功
- `code > 0`：业务错误，格式为 `{HTTP状态码后两位}{序号}`，如 `40901`
- `data`：成功时为业务数据，失败时为 `null` 或错误详情

## 错误码一览

| 错误码 | HTTP 状态码 | 含义                          |
| ------ | ----------- | ----------------------------- |
| 0      | 200/201     | 成功                          |
| 40101  | 401         | 凭证无效                      |
| 40102  | 401         | Refresh Token 无效或已过期    |
| 40901  | 409         | 用户名或邮箱已存在            |
| 42201  | 422         | 请求参数校验失败              |

## 安全设计要点

1. **密码存储**：bcrypt 哈希，cost factor ≥ 12，永远不以明文存储或传输
2. **JWT 签名**：使用 HS256 + 256 位密钥（生产环境建议 RS256 非对称签名）
3. **Token 轮转**：每次刷新签发新 Refresh Token，旧 Token 立即失效
4. **重用检测**：已轮转的 Token 被再次使用时，撤销该用户全部 Refresh Token
5. **传输安全**：所有接口必须通过 HTTPS 访问（由 DevOps 在反向代理层配置）
6. **防枚举**：登录失败不区分"用户不存在"和"密码错误"
7. **速率限制**：建议对 `/auth/login` 和 `/auth/refresh` 配置 rate limiting（如 5 次/分钟/IP）

## 环境变量

| 变量名                  | 说明                  | 示例值                              |
| ----------------------- | --------------------- | ----------------------------------- |
| `DATABASE_URL`          | PostgreSQL 连接串     | `postgresql+asyncpg://user:pass@localhost:5432/auth_db` |
| `JWT_SECRET_KEY`        | JWT 签名密钥          | 256 位随机字符串                    |
| `JWT_ALGORITHM`         | 签名算法              | `HS256`                             |
| `ACCESS_TOKEN_EXPIRE_MINUTES` | Access Token 有效期（分钟） | `15`                          |
| `REFRESH_TOKEN_EXPIRE_DAYS`   | Refresh Token 有效期（天）  | `7`                           |
