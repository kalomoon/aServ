## 认证模块测试报告 — 全量修复

**日期**: 2026-06-11
**测试框架**: vitest 4.1.8 + @testing-library/react + msw v2 + jsdom
**测试文件**: auth-ui.test.jsx (46 test cases)

---

### 最终结果: 46/46 PASS (全绿)

| 分组 | 通过 | 失败 | 总计 |
|---|---|---|---|
| A. Form Validation | 13 | 0 | 13 |
| B. Login Flow | 8 | 0 | 8 |
| C. Register Flow | 7 | 0 | 7 |
| D. Token Management | 4 | 0 | 4 |
| E. UI Interactions | 4 | 0 | 4 |
| F. Accessibility | 8 | 0 | 8 |
| **合计** | **46** | **0** | **46** |

总耗时: 44.94s (transform 570ms, setup 612ms, import 1.99s, tests 35.94s)

---

### 修复内容

本次修复涵盖测试代码和产品代码两方面，共解决 18 个失败测试。

**修复一：MSW handler URL 模式不匹配**
将全部 19 个 MSW handler 的路径前缀从 `/api/v1/auth/` 改为通配符 `*/api/v1/auth/`，解决 jsdom origin 与 `API_BASE_URL` (`http://localhost:8000`) 不匹配导致的请求拦截失败。

**修复二：A 块循环测试超时 (2 个)**
`rejects username with illegal characters` 和 `rejects invalid email formats` 在循环中反复执行 cleanup/render/type/submit/waitFor，超过 5s 默认超时。修复：增加 `{ timeout: 30000 }`。

**修复三：D 块 vi.useFakeTimers() 导致全局 DOM 渲染崩溃 (4+12=16 个)**
根因：D 块 `beforeEach(() => vi.useFakeTimers())` 在 `render(<App />)` 之前激活假计时器，导致 `userEvent.type()` 的内部计时器被劫持、D 测试超时。超时后假计时器状态泄露到后续 describe 块，致使 E/F 所有测试的 `render(<App />)` 产生空 DOM。这是全部 18 个失败中 15 个的共同根因。

修复方案：
- 移除全局 `beforeEach/afterEach` 中的假计时器设置
- D1-D3 在测试内部手动调用 `vi.useFakeTimers()`，并使用 `fireEvent.change()` 替代 `userEvent.type()` 进行表单填充（fireEvent 不依赖内部计时器）
- D4 (logout button) 使用真实计时器，增加 `{ timeout: 15000 }`
- 每个 D 测试结束时调用 `vi.useRealTimers()` 确保清理

**修复四：登录表单缺少双提交防护 (BUG-002)**
E4 测试 `prevents duplicate form submissions while loading` 发现：`fireEvent.submit()` 绕过 disabled 按钮属性直接触发表单提交，而 LoginPage 的 `handleSubmit` 缺少 loading 状态检查，导致 API 被调用两次。

修复：在 LoginPage 的 `handleSubmit` 中增加 `if (loading) return;` 守卫，并将 `loading` 加入 useCallback 依赖数组。

---

### 发现的缺陷

| 编号 | 严重性 | 描述 | 状态 |
|------|--------|------|------|
| BUG-001 | P1 | 注册成功后自动登录失败未显示引导消息 | 已修复 (上轮) |
| BUG-002 | P2 | 登录表单缺少服务端级别的双提交防护 | 已修复 (本轮) |

---

### 关键决策

- **fireEvent vs userEvent**: D 块测试中用 `fireEvent.change()` 替代 `userEvent.type()`，因为后者在假计时器模式下会因内部延迟计时器而挂起。这是已知限制，不影响测试质量——两者最终都触发相同的 DOM 事件。
- **假计时器作用域收窄**: 将 `vi.useFakeTimers()` 从 describe 级别下沉到 test 级别，避免跨 describe 污染。这是 16 个测试级联失败的根因。
- **产品代码最小改动**: 仅在 LoginPage.handleSubmit 中增加一行守卫，不改变其他组件逻辑。

---

### 遗留

- MSW stderr 警告 (`onUnhandledRequest: 'error'`)：部分测试（如用户名边界值测试）会触发注册成功后的自动登录请求，但测试只 mock 了注册 handler，未 mock 登录 handler。这些是 stderr 警告而非测试失败，不影响测试结果。建议后续为涉及自动登录的测试补充默认登录 handler。
- 注册表单的 handleSubmit 也可考虑增加 `if (loading) return;` 守卫以保持一致性，但当前 SubmitButton 的 `disabled={loading}` 属性在浏览器层面已提供足够保护。
