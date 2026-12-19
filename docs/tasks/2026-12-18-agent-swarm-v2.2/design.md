# Upgrade Requirements: `agent-swarm` v2.2 — Multi-Plan Continuity, Handover & NFR/UI Gates

> **Status:** APPROVED (requirements + ADR-01..ADR-13 chốt qua /grill-me ngày 2026-12-18 — xem mục 6)
> **Task:** [`TASK.md`](TASK.md) · **Contracts:** [`contracts.md`](contracts.md) · **Plans:** [`plans/`](plans/)
> **Purpose:** Tài liệu tổng hợp yêu cầu nâng cấp cho `agent-swarm` từ thực tế triển khai TaskFlow MVP và feedback người dùng, dùng làm đầu vào cho phiên lên kế hoạch kiến trúc (`/plan` hoặc `/grill-me` trên model High).

---

## 1. Problem Statement (Bối cảnh & Lỗ hổng thực tế)

`agent-swarm` v2.1 hoạt động hiệu quả với các task đơn lẻ (1 plan nhỏ–vừa trong 1 context window), nhưng bộc lộ **4 nhóm hạn chế** khi chạy dự án/feature lớn (như toàn bộ MVP):

1. **Quá tải 1 plan / 1 context window:** Một feature lớn không thể nhồi trọn vào 1 plan hoặc 1 session; khi chia nhỏ nhiều phase chi tiết thì dễ chồng lấp phạm vi, quên context và phá vỡ invariant của phase trước.
2. **Thiếu biên bản bàn giao chuẩn cho subagent & đổi session:** `Worker Brief` (4 dòng) và `[done]` (3 dòng) hiện quá mỏng để truyền đầy đủ ngữ cảnh, invariant cấm phá, rủi ro cần tránh và phần tồn đọng bàn giao cho agent/phase/context window tiếp theo.
3. **False-green NFR ngay từ khâu review plan:** `Phase-0 [plan-audit]` chưa có checklist bắt buộc rà edge case và kiểm tra xem NFR định lượng (vd: UI `< 100ms`, mượt với 10,000 item) có được test đúng tầng hay không (dẫn đến unit test pure JS `PASS` trong khi DOM thật lag > 3s vì thiếu phân trang/virtualization).
4. **Thiếu audit hiệu năng/scale và UI edge cases ở Phase 2–2.5:** `quality-reviewer` chưa bắt lỗi scale tĩnh (unbounded DOM render, full DB reload mỗi thao tác), `ui-agent` chưa có checklist UI edge case + ngưỡng `BLOCKER` cho độ trễ tương tác, và `check-close.mjs` chưa có cổng chặn cứng cho UI.

---

## 2. Goals & Non-Goals

### Goals
- Hỗ trợ mượt các feature/dự án lớn xuyên **nhiều plan** và **nhiều context window** mà không mất ngữ cảnh hay chồng lấp phase.
- Chuẩn hóa tổ chức tài liệu dự án theo phong cách **Google Engineering Docs** (tách bạch Design Doc/SRS, ADR, Phase Plans, Handover).
- Bắt lỗi **edge case, NFR sai tầng, scale/pagination và UI latency** từ Phase 0 (plan audit) đến Phase 2–2.5 (UI & Quality review).
- Giữ `agent-swarm` nhẹ token, tương thích ngược với luồng 1-plan đơn giản hiện tại, và chạy đồng nhất trên cả 3 harness (Antigravity, Claude Code, Codex CLI) + Generic `AGENTS.md`.

### Non-Goals
- Không biến `agent-swarm` thành hệ thống quản lý dự án cồng kềnh hay bắt buộc mọi bugfix nhỏ phải tạo đủ Design Doc/ADR/Epic.
- Không thêm phụ thuộc runtime bên ngoài vào `scripts/` (giữ nguyên pure Node.js ESM).

---

## 3. Consolidated Upgrade Requirements

### Pillar 1 — Task-Folder-Per-Unit, Explicit Lifecycle & Google-Style Docs
- **REQ-1.1 (Mỗi Task/Epic 1 folder riêng — tránh để rời):** Thay vì thả phẳng file plan vào `docs/plans/`, mỗi task/feature lớn có 1 thư mục độc lập (tài liệu cấp repo như `README.md`, `CHANGELOG.md`, `docs/adr/` giữ ở cấp repo):
  - `docs/tasks/<YYYY-MM-DD>-<slug>/TASK.md` — Metadata, trạng thái vòng đời, danh sách phase/plan và tiến độ tổng.
  - `docs/tasks/<YYYY-MM-DD>-<slug>/design.md` — Design Doc / SRS / RFC kiểu Google (mục tiêu, kiến trúc, NFR, out-of-scope; tùy chọn với task nhỏ).
  - `docs/tasks/<YYYY-MM-DD>-<slug>/contracts.md` — Frozen Contracts & Invariant Registry xuyên suốt các phase.
  - `docs/tasks/<YYYY-MM-DD>-<slug>/plans/` — Các Phase Plan độc lập (`01-foundation.md`, `02-core.md`, ...), mỗi plan đạt chuẩn `check-plan.mjs`.
  - `docs/tasks/<YYYY-MM-DD>-<slug>/handovers/` — Biên bản bàn giao giữa các phase / context window.
  - *(Tương thích ngược)* Task nhỏ 1-plan vẫn hỗ trợ gọn (không ép sinh file thừa) và vẫn đọc được `docs/plans/<task>.md` cũ.
- **REQ-1.2 (Vòng đời chuẩn của Task — Task Lifecycle):** Định nghĩa state machine rõ ràng trong `TASK.md` (và đồng bộ với runtime `.swarm/`):
  - `DRAFT` (intake / design) → `READY` (qua `check-plan` + `[plan-audit]`) → `IN_PROGRESS` (đang chạy phase; hỗ trợ chuyển tạm `PAUSED_HANDOFF` khi đổi context window) → `IN_REVIEW` (Phase 2.5 reviews) → `COMPLETED` (qua `check-close`, giữ Human Gate Law #5) → `ARCHIVED` (hoặc `CANCELLED`).
  - Mỗi chuyển trạng thái gắn với điều kiện cổng (gate) rõ ràng, tránh nhảy cóc hoặc bỏ dở không rõ trạng thái.
- **REQ-1.3 (Hỗ trợ Feature nhiều Plan, Parallel DAG & Chống chồng lấp liên Phase):**
  - Mở rộng `spec/PLAN.template.md` và `scripts/check-plan.mjs` với metadata tùy chọn (`Task-Folder`, `Depends-On`, `Parallel-Group`, `Inherited-Invariants`).
  - Thêm **Plan Size Guard** trong `plan-intake`: khi phạm vi quá lớn, chủ động tách thành chuỗi Phase Plan trong `plans/` và gắn nhãn rõ những Phase Plan nào `Parallel-Safe` (phụ thuộc đã xong + `Scope / Lanes` hoàn toàn tách bạch) để có thể chạy song song trên worktree + conversation riêng khi người dùng kích hoạt (opt-in, không tự động mở conversation ngầm để tránh đốt quota/xung đột merge).
  - `contracts.md` đóng vai trò **Frozen Contract & Invariant Registry** để Phase `N+1` luôn bám ranh giới đã chốt của Phase `N` và không vô tình ghi đè/làm lại.
- **REQ-1.4 (Cô lập runtime `.swarm/` theo Task/Phase):** Thay vì chỉ có 1 slot `.swarm/SHARED_MEMORY.md` bị ghi đè giữa các task, hỗ trợ lưu lịch sử runtime theo `.swarm/runs/<task-id>/<phase>/` (với con trỏ active task rõ ràng, vẫn tương thích ngược với hook hiện tại).

### Pillar 2 — Multi-Context-Window Continuity & Formal Handover
- **REQ-2.1 (Checkpoint, Lightweight Checklist & Resume protocol):** Mở rộng `TASK.md` / `.swarm/SHARED_MEMORY.md` (hoặc `.swarm/CHECKPOINT.md`) với:
  - **Lightweight Task Checklist (`- [ ]` / `- [/]` / `- [x]`):** Bảng danh sách task siêu gọn (~15–20 dòng) tách khỏi file plan chi tiết để người và agent nhìn nhanh tiến độ và đánh dấu hoàn thành mà không phải đọc lại toàn bộ plan. Cập nhật trạng thái qua Single-Writer (Orchestrator tick khi nhận `Exit Record`) hoặc CLI file-locked atomic tick (`task-tick.mjs`) để tránh race condition khi nhiều subagent chạy song song.
  - **Resumable Checkpoint & Mid-Phase Pause:** `Current Phase`, `Completed Lanes` (kèm commit/diff proof), `In-Progress / Pending Lanes`, `Active Blockers / Decisions`, `Next Exact Action`. Khi context window sắp đầy giữa chừng (~150k–200k token hoặc trước `/compact`), Orchestrator có thể chủ động xuất `handovers/<phase>-pause.md` và đặt `TASK.md = PAUSED_HANDOFF` để mở session mới nối tiếp ngay không mất bước nào.
  - Định nghĩa quy trình **Resume** rõ ràng trong `skills/agent-swarm/SKILL.md` và `agents/orchestrator.md`: khi mở context window mới hoặc sau `/compact`, Orchestrator chỉ cần đọc `TASK.md` / `CHECKPOINT` + `Handover` gần nhất để tiếp tục đúng điểm dừng mà không lặp lại bước đã xong.
- **REQ-2.2 (Biên bản bàn giao 2 chiều cho Subagent):** Nâng cấp mẫu bàn giao trong `spec/SWARM_SPEC.md` và `agents/*.md` gồm 2 phần chuẩn, gọn nhưng đủ ý:
  - **Input Handover Brief (Orchestrator → Subagent):**
    - `Task & Phase Context` (đã làm gì trước đó),
    - `Context Files to Read` (file liên quan cần đọc ngoài `OWNS`),
    - `Frozen Contracts & Invariants (MUST NOT BREAK)`,
    - `Known Edge Cases & Pitfalls`,
    - `Performance Budget & Required Evidence` *(khi task có NFR / quy mô dữ liệu)*,
    - `OWNS / MUST NOT TOUCH / SAFE_FLAGS`,
    - `Verifiable DONE MEANS`.
  - **Output Exit Record (Subagent → Orchestrator / Next Agent):**
    - `Touched Files & Key Changes (file:line)`,
    - `Verification Proof (cmd, exit code, snippet)`,
    - `Known Gaps / Trade-offs / Deferred Items`,
    - `Pitfalls & Lessons` (tối đa 3 gạch đầu dòng: lỗi thật đã vấp phải / nguyên nhân gốc / cách tránh),
    - `Downstream Impact` (lưu ý bắt buộc cho lane/phase/reviewer tiếp theo).
- **REQ-2.3 (Vòng lặp Đúc kết Kinh nghiệm — Self-Correction & Lessons Learned Loop):**
  - Bất cứ khi nào xảy ra lỗi thật trong Phase 2 / 2.5 / 3 (`FAIL`, `BLOCKER`, `INCONCLUSIVE`, hoặc `[escalate]`), subagent tự tổng kết tối đa 3 gạch đầu dòng theo mẫu **`Sai gì (Symptom) → Nguyên nhân gốc (Root Cause) → Quy tắc tránh lần sau (Prevention Rule)`** trong `Output Exit Record`.
  - Tại Phase 4 (`COMPLETED`), Orchestrator chắt lọc các `Prevention Rule` có tính tái sử dụng cao (loại bỏ lỗi lặt vặt dùng 1 lần) và ghi ngắn gọn theo tag (`[UI]`, `[NFR]`, `[Infra]`, `[Test]`, `[Plan]`) vào `docs/LESSONS.md` (có cơ chế giới hạn độ dài/gom nhóm để không phình context).
  - Ở Phase 0 (`brainstorm`, `plan-intake`, `[plan-audit]`) và khi tạo `Input Handover Brief`, Orchestrator bắt buộc đọc `docs/LESSONS.md` để tự động nhúng các `Prevention Rule` liên quan vào `Known Edge Cases & Pitfalls`, tránh lặp lại lỗi tương tự ở các task tương lai.
- **REQ-2.4 (Kỷ luật Phase 3 Repair — Systematic Debugging & Receiving Code Review):**
  - Bổ sung vào `agents/code-agent.md` cho Phase 3 (trong trần `N = 2` retry):
    - **Cấm sửa mò (Systematic Debugging):** Trước mỗi lần sửa bắt buộc nêu rõ **Root Cause + giả thuyết** từ log/code thật; nếu lần 1 trượt, lần 2 phải đổi giả thuyết chứ không vá đè triệu chứng.
    - **Tiếp nhận Review có phản biện kỹ thuật (Receiving Code Review):** Xác minh từng finding từ `spec-reviewer`/`quality-reviewer`/`ui-agent` trên code thật để sửa tận gốc; nếu finding dựa trên giả định sai, phản biện bằng `file:line` + bằng chứng lên Orchestrator thay vì mù quáng sửa hỏng logic.
- **REQ-2.5 (Quy tắc Decision Change & Conflict Check — No Blind Pivot tại 4 điểm chuyển hướng):**
  - Kích hoạt bắt buộc tại **4 Pivot Points**: (a) Phase 3 Escalation / Circuit Breaker (`N = 2` khi lỗi lặp lại), (b) Phase 1B `[escalate] NEED_SPINE_EDIT` (sửa contract/spine ảnh hưởng lane song song & `test-agent`), (c) Người dùng chủ động đổi yêu cầu giữa chừng (*Mid-Run Change Request*), và (d) Chuyển tiếp `Phase N → Phase N+1` khi cần thay đổi `Inherited-Invariants` / `contracts.md`.
  - Quy trình 3 bước thống nhất:
    1. **Root-Cause / Impact Brief trước khi chốt:** Nêu rõ giả định/quyết định ban đầu nào không còn đúng hoặc đang bị thay đổi và vì sao (không chỉ ném log lỗi thô).
    2. **Rà soát xung đột trước khi chạy tiếp (No Blind Pivot):** Bắt buộc đối chiếu quyết định mới với `design.md` (ADRs/NFR/Out-of-Scope), `contracts.md`, `plans/*.md` (AC/Scope/Test Matrix) và các lane đã hoàn thành / đang chạy song song.
    3. **Hóa giải xung đột & đồng bộ nguồn chân lý:** Nếu phát hiện xung đột → dừng báo rõ từng điểm xung đột + phương án hóa giải để hỏi chốt tiếp; khi hết xung đột mới ghi `Supersedes: ADR-xx`, cập nhật `contracts.md`/`PLAN` (re-run `check-plan.mjs` nếu đổi Scope/AC), reset retry (nếu từ Phase 3) và phát `Input Handover Brief` / handoff delta tới các lane bị ảnh hưởng.

### Pillar 3 — Composable `brainstorm`, Adaptive `plan-intake` & Deep Edge-Case Audit (Phase 0)
- **REQ-3.0 (Kiến trúc 5 Composable Core Skills):**
  - Chuẩn hóa plugin `agent-swarm` thành **5 skill lõi gọn nhẹ, dùng lẻ được và kết nối thành 1 workflow tổng qua `/agent-swarm`**:
    1. `skills/brainstorm/SKILL.md` *(mới — tự viết mới ~45–60 dòng, sạch license, 100% portable trên Antigravity/Claude/Codex)* — kết hợp phỏng vấn theo cây quyết định (*decision-tree grilling*), so sánh 2–3 phương án + trade-offs, tự ghi nhận các **ADR ngắn (`Context → Decision → Trade-off`)** vào `design.md` / `docs/adr/`, và rà 6 chiều (*Functional/Failure*, *Data Scale/NFR*, *Architecture*, *Security*, *UI/UX*, *Verification Layer*) → tạo `docs/tasks/<slug>/design.md` (`TASK.md = DRAFT`) để user duyệt trước khi viết plan (dùng lẻ khi mới có ý tưởng, hoặc `/agent-swarm` tự gọi cho Epic/MVP lớn; bỏ qua với bugfix nhỏ).
    2. `skills/plan-intake/SKILL.md` *(nâng cấp, Adaptive Depth)* — chuyển `design.md` (hoặc yêu cầu đã rõ) thành `contracts.md` + chuỗi Phase Plans (`plans/01-*.md`, ...) đạt `check-plan` + `[plan-audit]` (`READY`).
    3. `skills/nfr-audit/SKILL.md` *(mới)* — audit hiệu năng/scale/Anti-False-Green (dùng lẻ hoặc tự kích hoạt trong `spec-reviewer` / `quality-reviewer`).
    4. `skills/ui-audit/SKILL.md` *(mới)* — audit UI edge cases & runtime latency (dùng lẻ hoặc tự kích hoạt trong `ui-agent`).
    5. `skills/agent-swarm/SKILL.md` *(nhạc trưởng)* — nối cả 4 skill trên + Checkpoint/Resume + Handover + `docs/LESSONS.md`.
- **REQ-3.1 (Checklist Edge Case & NFR trong `brainstorm`, `plan-intake` và `spec-reviewer`):**
  - Cập nhật `skills/plan-intake/SKILL.md` và `agents/spec-reviewer.md` (Section 3: Phase-0 `[plan-audit]`):
    - Bắt buộc rà soát đủ 6 nhóm edge case trước khi `Verdict: PASS`: `null/empty`, `inclusive/exclusive boundaries`, `concurrency / duplicate submit`, `scale / large dataset (pagination/virtualization)`, `malformed / untrusted input`, và `I/O / error recovery`.
    - **Luật NFR đúng tầng kiểm thử (Anti-False-Green Rule):** Mọi NFR định lượng về hiệu năng/UI (vd: phản hồi UI `< 100ms`, mượt với 10,000 bản ghi) **bắt buộc** phải có test case đo ở đúng tầng thực thi (ví dụ E2E/browser timing test với seeded large dataset), không chấp nhận chỉ dùng unit test pure function làm bằng chứng đạt NFR UI.
    - Nếu plan thiếu phân trang/virtualization cho danh sách có thể lớn (theo NFR) hoặc test NFR sai tầng → `spec-reviewer` phải đánh `[Important]` (`NEEDS_REVISION`).
- **REQ-3.2 (`Expected Data Scale` & `Performance Budget` theo từng dự án):**
  - `plan-intake` bắt buộc hỏi/xác định **quy mô dữ liệu dự kiến (`Expected Data Scale`)** và **ngân sách hiệu năng (`Performance Budget`)** phù hợp với môi trường dự án (không hardcode 1 ngưỡng cứng cho mọi app); chỉ dùng ngưỡng fallback khi plan không khai báo.

### Pillar 4 — Bundled `nfr-audit` & `ui-audit` Skills, Runtime Latency & Scale Gates (Phase 2 & 2.5)
- **REQ-4.0 (Tách thành 2 Bundled Skills chuyên biệt — Lazy-Load, Nhẹ Token):**
  - Đóng gói `skills/nfr-audit/SKILL.md` (NFR/Scale audit, Anti-False-Green, pagination/virtualization, DB reload, latency budget + **reference menu** các metric tùy chọn theo ngữ cảnh: seeded scale tiers, latency, query count, UI render) và `skills/ui-audit/SKILL.md` (UI edge cases, long-text, rapid double-click, modal focus trap, form preservation, responsive, runtime latency `BLOCKER`) ngay trong `agent-swarm`.
  - Prompt trong `agents/{ui-agent,quality-reviewer,spec-reviewer}.md` giữ siêu gọn (chỉ nêu điều kiện kích hoạt skill tương ứng + ngưỡng đánh `FAIL`/`BLOCKER`), tránh tốn token cho các task không đụng UI/NFR nhưng vẫn cưỡng chế 100% khi chạm phạm vi.
- **REQ-4.1 (Nâng cấp `agents/ui-agent.md` + `skills/ui-audit/SKILL.md`):**
  - Bổ sung checklist bắt buộc cho UI audit:
    1. **Runtime Latency Budget:** Đo thời gian tương tác thực tế (create/edit/filter/search/render) đối chiếu với `Performance Budget` trong plan (fallback `> 1000ms` cho thao tác cục bộ) → vượt ngưỡng đánh **`BLOCKER`** (không cho `UI_UX_PASS`).
    2. **Large-List & Scale UX:** Kiểm tra hiển thị với dataset lớn (có pagination / virtualization không, có đóng băng main thread không).
    3. **Common UI Edge Cases:** Text dài kịch biên (tràn khung/ellipsis/wrap), rapid double-click / submit trùng, modal focus trap & phím Esc/Enter, giữ nguyên dữ liệu form khi lỗi, responsive Desktop/Tablet/Mobile, Empty/Loading/Error/Success states, `0 console errors`.
- **REQ-4.2 (Nâng cấp `agents/quality-reviewer.md`):**
  - Bổ sung mục **NFR & Scale Static Audit**: phát hiện và đánh **`[Important]` (`Verdict: FAIL`)** đối với các anti-pattern rõ ràng trên đường nóng:
    - Render unbounded list (`.map()` toàn bộ danh sách có thể lên hàng nghìn phần tử mà không phân trang/windowing).
    - Full-table / full-DB reload sau mỗi thao tác CRUD đơn lẻ gây lag UI.
    - Thuật toán `O(n²)` trong render/filter loop hoặc tác vụ I/O/JSON parse nặng chặn main thread.
- **REQ-4.3 (Hard UI Gate tùy chọn/mặc định trong `check-close.mjs` & `policy-core`):**
  - Cho phép `ui-agent` ghi duy nhất `.swarm/reviews/ui.md` (tương tự `spec.md` / `quality.md`, vẫn `readOnly` trên repo source) với format `Verdict: PASS | FAIL | INCONCLUSIVE | SKIPPED` và `Reviewed-Diff: sha256:<hex>`.
  - Khi diff chạm active preset `uiGlobs` (và cấu hình `review.requireUiReview` bật), `check-close.mjs` yêu cầu `.swarm/reviews/ui.md` có `Verdict: PASS` khớp fingerprint trước khi cho phép `Status: CLOSED`.
- **REQ-4.4 (Trạng thái `INCONCLUSIVE` & Validate bằng chứng bằng code):**
  - Mở rộng verdict chuẩn của `spec.md`, `quality.md`, `ui.md` thành `PASS | FAIL | INCONCLUSIVE | SKIPPED` (trong đó `INCONCLUSIVE` dùng khi thiếu dữ liệu đo / không thể xác minh và **chặn `check-close.mjs`** tương tự `FAIL`).
  - `check-close.mjs` validate cấu trúc file review: `Verdict: PASS` **bắt buộc phải có block `Evidence:`** không rỗng (cấm tự đánh `PASS` thiếu bằng chứng).
- **REQ-4.5 (Tài liệu hóa Recommended Companion Skills trong `README.md`):**
  - Không copy/bundle skill của bên thứ 3 vào repo `agent-swarm`; bổ sung bảng **Optional Recommended Companion Skills** trong `README.md` map theo từng khâu/subagent (vd: `mattpocock/skills` (`grill-me`, `write-a-prd`) / `obra/superpowers` (`brainstorming`) làm đầu vào tùy chọn cho PRD/Design, `UIUXProMax`, `addyosmani/{performance-optimization,debugging-and-error-recovery,test-driven-development,security-and-hardening,documentation-and-adrs}`, `clean-architecture`, `ponytail`, `agy-fast`, `strix`) kèm lệnh cài 1 dòng để user tự chọn cài theo stack.

---

## 4. Nguyên tắc triển khai & Regression Strategy

- **Không thêm Agent mới:** Giữ nguyên kiến trúc 3-layer hiện có (`orchestrator`, `code-agent`, `test-agent`, `fast-executor`, `security-agent`, `ui-agent`, `docs-agent`, `spec-reviewer`, `quality-reviewer`), chỉ nâng cấp trách nhiệm, bundled skills và cổng kiểm soát bằng code.
- **Bảo toàn hồi quy (Regression Strategy):** 100% bộ `node --test` hiện có (`hook-selftest`, `agy-contract`, `doc-contracts`, `check-plan`, `check-close`, ...) phải giữ xanh; mọi tính năng mới (Task Folder, Multi-Plan, Hard UI Gate) phải tương thích ngược với luồng 1-plan cũ trong `docs/plans/`.
- **Mở đầu kế hoạch High-model bằng 1 mục ngắn `Audit & Root Cause`:** Đối chiếu nhanh code thực tế trước khi chia Phase Plan nâng cấp.

---

## 5. Open Design Decisions (Chốt khi lên Plan với model High)

1. **Vị trí lưu Handover & Checkpoint:** Lưu hoàn toàn trong `.swarm/` (gitignored, sạch git) hay cho phép xuất `docs/handovers/` vào git cho các Epic nhiều plan?
2. **Ngưỡng bật Hard UI Gate (`review.requireUiReview`):** Mặc định `true` khi diff khớp `uiGlobs` (auto-`SKIPPED` nếu không chạm UI) hay opt-in qua `.swarm/swarm.config.json` để tránh làm chậm các dự án CLI/backend?
3. **Cách tách bản phát hành nâng cấp:** Triển khai thành **2 Phase Plan nối tiếp** (Plan A: Prompt/Docs/Template/Handover/Audit Checklist — rủi ro thấp; Plan B: `check-plan.mjs` multi-plan metadata + `check-close.mjs` / `policy-core` Hard UI Gate + full `node --test` coverage) hay gộp chung 1 đợt?
4. **Quyền ghi `.swarm/reviews/ui.md`:** Cần cập nhật `agents/ui-agent.md`, `scripts/lib/policy-core.mjs`, `scripts/lib/lanes.mjs`, `scripts/check-close.mjs`, `scripts/sync-adapters.mjs` và bộ `tests/{hook-selftest,agy-contract,doc-contracts}.test.mjs` đồng bộ cho cả 3 harness.

> Tất cả 4 câu hỏi trên đã được chốt ở mục 6 (ADR-03, ADR-04, ADR-01, ADR-05).

---

## 6. Architecture Decision Records (chốt 2026-12-18)

### Audit & Root Cause (đối chiếu code v2.1 thực tế)
- `spec/SWARM_SPEC.md` §3 chỉ có `Worker Brief` 4 dòng và `[done]` 3 dòng → thiếu ngữ cảnh/invariant khi giao việc (REQ-2.2).
- `scripts/lib/review.mjs` `parseVerdict()` chỉ nhận `# Review: spec|quality`, `VALID_VERDICTS = PASS|FAIL|SKIPPED`, không có `Evidence:` và gặp dòng lạ là báo lỗi `unexpected line` → phải mở rộng parser (REQ-4.3/4.4).
- `scripts/lib/lanes.mjs` `REVIEW_ROLE_OWNERS` chỉ có `spec.md`, `quality.md`, `plan.md`; `policy-core.mjs` `REVIEWER_ROLES` suy ra từ map này và `EXPECTED_REVIEWER_OWNS` hardcode 2 reviewer → thêm `ui.md` sẽ biến `ui-agent` thành reviewer role (ảnh hưởng luật E15).
- `check-plan.mjs --json` bị khóa đúng 7 key bởi test → không được thêm key.
- Orchestrator mặc định chỉ có `owns: [".swarm/**"]` (`state.mjs` `buildRoleEntry`) → **không ghi được `docs/tasks/**` khi `ACTIVE`**; mọi file ngoài `.swarm/` thay đổi trong run đều nằm trong review fingerprint (`computeReviewFingerprint` chỉ loại `.swarm`).
- `sync-adapters.mjs` `exportPlanIntakeSkill()` và `install.mjs` `LOOSE_SKILL_NAMES` hardcode `plan-intake` / `agent-swarm` → skill mới sẽ không có trên Claude/Codex/generic nếu không tổng quát hóa.
- `docs/plans/2026-12-13-state-resume-archive.md` (READY nhưng **chưa implement**: không có `swarm-state.mjs`, `archive-run.mjs`) chồng lấn REQ-1.4/2.1/2.4.
- `plan-intake` hiện ghi "delegate sang `/grill-me`" nhưng agent không tự gọi được slash command.

### ADR-01 — Tách 3 Phase Plan nối tiếp
- **Context:** Phạm vi ~40 file, gồm cả prompt (rủi ro thấp) lẫn hook/policy (rủi ro cao).
- **Decision:** `01-prompts-docs-skills` → `02-code-gates` → `03-runtime-continuity`; mỗi plan là 1 lần chạy `/agent-swarm` độc lập, plan sau chỉ bắt đầu khi plan trước `CLOSED`.
- **Trade-off:** 3 lần Phase 0/4 tốn thêm quota, đổi lại mỗi run vừa 1 context window và lỗi được cô lập.

### ADR-02 — Supersede plan `state-resume-archive`
- **Decision:** Không dùng `.swarm/state.json` (tránh 2 nguồn chân lý). Plan 03 chỉ giữ 2 phần cơ học: `archive-run.mjs` (= REQ-1.4) và `resume.mjs` chỉ đọc. Luật Root-Cause-First chuyển sang Plan 01 (REQ-2.4). Plan cũ đánh dấu `SUPERSEDED`.

### ADR-03 — Checkpoint/Handover 2 tầng
- **Decision:** Trong lúc `ACTIVE`: `.swarm/CHECKPOINT.md`, `.swarm/handovers/*.md`, `.swarm/lessons.draft.md` (Orchestrator-only, ngoài fingerprint). Ở ranh giới plan (trước `ACTIVE` hoặc sau `CLOSED`, khi hook đã tắt): Orchestrator cập nhật `docs/tasks/<slug>/TASK.md`, xuất handover chính thức vào `docs/tasks/<slug>/handovers/`, và tạo **Boundary Commit** trước khi lấy `Base Commit` của plan tiếp theo. Không có `task-tick.mjs`.
- **Hệ quả:** `IN_REVIEW` và `PAUSED_HANDOFF` là trạng thái cấp run (ghi trong `.swarm/CHECKPOINT.md` → `Run-State`), không ghi vào `TASK.md` giữa run. `TASK.md` `Lifecycle` chỉ đổi ở ranh giới: `DRAFT → READY → IN_PROGRESS → COMPLETED → ARCHIVED | CANCELLED`.

### ADR-04 — Hard UI Gate mặc định `auto`
- **Decision:** `ui.md = PASS` chỉ bắt buộc khi diff từ `Base Commit` chạm `uiGlobs` của `.swarm/swarm.config.json`; không chạm thì `check-close` bỏ qua (không cần file). Tắt bằng `review.requireUiReview: false` (harness không có browser).

### ADR-05 — `Evidence:` bắt buộc khi `PASS` + `INCONCLUSIVE`
- **Decision:** Áp cho `spec.md`, `quality.md`, `ui.md` khi `Verdict: PASS` (không áp cho `plan.md`, `SKIPPED`). `INCONCLUSIVE` chặn close như `FAIL`. Fixture test cũ được **bổ sung** dòng `Evidence:` (không xóa assertion) + test mới chứng minh `PASS` thiếu Evidence bị chặn.

### ADR-06 — Multi-plan metadata: `check-plan` (format) + `check-task.mjs` (đồ thị)
- **Decision:** `## Plan Metadata` tùy chọn; `check-plan` chỉ kiểm format (giữ 7 key, lỗi vào `missing[]`). Script mới `check-task.mjs` kiểm tra cả task: `Lifecycle`, plan tồn tại + READY, `Depends-On` không vòng, `Parallel-Group` không chồng lấn lane (`globsOverlap`), và `nextRunnable`.
- **Trade-off:** Thêm 1 script, nhưng hook kích hoạt không phải đọc plan anh em (nhanh, ít điểm lỗi).

### ADR-07 — Dogfood task-folder ngay cho v2.2
- **Decision:** Toàn bộ đợt này nằm trong `docs/tasks/2026-12-18-agent-swarm-v2.2/`.

### ADR-08 — Runtime: run đang chạy giữ ở gốc `.swarm/`, archive sau `CLOSED`
- **Decision:** Hook không đổi. `archive-run.mjs` chuyển run đã `CLOSED` sang `.swarm/runs/<task-slug>/<plan-id>-<YYYYMMDD-HHmm>/` (plan lẻ: `.swarm/runs/_adhoc/<plan-slug>-<YYYYMMDD-HHmm>/`), giữ `swarm.config.json`, từ chối khi `ACTIVE` hoặc symlink thoát.

### ADR-09 — Export skill tổng quát trong Plan 01
- **Decision:** `sync-adapters.mjs` + `install.mjs` dùng 1 danh sách skill dùng chung để 3 skill mới có trên cả Claude/Codex/generic ngay khi ra mắt; output của `plan-intake` hiện tại giữ nguyên byte.

### ADR-10 — Phân vai `brainstorm` / `plan-intake`
- **Decision:** `brainstorm` sở hữu toàn bộ phỏng vấn (1 câu/lần + đáp án đề xuất, dùng `ask_question`/tool tương đương nếu có), 6 chiều rà soát, ADR → `design.md`. `plan-intake` chuyển `design.md` (hoặc yêu cầu đã rõ) thành `contracts.md` + `plans/*.md` với Plan Size Guard, chỉ hỏi lại khi còn lỗ hổng. Bỏ câu "delegate sang `/grill-me`"; `/grill-me` thành companion tùy chọn trong README.

### ADR-11 — `docs/LESSONS.md`
- **Decision:** Gom nháp vào `.swarm/lessons.draft.md` trong run; sau `CLOSED` Orchestrator lọc vào `docs/LESSONS.md`. Giới hạn ≤ 80 dòng, ≤ 8 rule/tag (`[UI]`, `[NFR]`, `[Infra]`, `[Test]`, `[Plan]`), gộp trùng, vượt thì thay rule ít giá trị nhất.

### ADR-12 — Dogfood bundle giữa các plan
- **Decision:** Sau mỗi plan `CLOSED` + người dùng duyệt (Law #5) → `node scripts/self-update.mjs` để plan sau chạy bằng bản mới; lỗi thì rollback `git checkout <ref> && node scripts/self-update.mjs`. Bump `2.2.0` ở cuối Plan 03; giữa chừng ghi `CHANGELOG.md` mục `Unreleased`.

### ADR-13 — Model routing (Carbon / Neon)
- **Decision:** Giữ `models.json` hiện có: Orchestrator + reviewer = `TIER_1_FRONTIER`/`TIER_2_REVIEWER` (Carbon), coder/test/docs = `TIER_2_SPECIALIST` (Neon), executor = `TIER_3_FAST_CHEAP`. Vì coder là Neon, mỗi plan ghi Contracts ở mức chữ ký hàm / tên heading cố định / regex để không phải tự suy luận kiến trúc.

### ADR-14 — Guardrail ergonomics (CR-01, 2026-12-19)
- **Context:** Dùng live trên Claude Code (cài global) lộ 3 điểm: (1) các guard so khớp văn bản lệnh (Law #5, chặn installer, ghi state bằng shell) chặn nhầm cả chữ nằm trong dấu nháy / heredoc; (2) Law #5 không có lối thoát do người dùng kiểm soát, kể cả khi chính họ yêu cầu push; (3) run dừng giữa chừng (hết quota) vẫn `Status: ACTIVE` nên khoá cả repo vô thời hạn.
- **Decision:** (a) Mọi guard dạng văn bản chỉ xét phần **thực sự được chạy**: bỏ chuỗi trong nháy và thân heredoc, trừ khi chúng được thực thi (`<shell> -c`, `eval`, `$(…)`/backtick, heredoc hoặc pipe vào shell); không parse được thì xét nguyên văn (fail-closed). (b) Ngoài run `ACTIVE`, Law #5 chỉ được nới khi tiến trình hook có env `AGENT_SWARM_ALLOW_PUBLISH=1` do người dùng đặt lúc mở harness; không bao giờ nới khi `ACTIVE`. (c) Run `ACTIVE` có `CHECKPOINT.md` `Run-State: PAUSED_HANDOFF` **và** file `.swarm/handovers/<plan-id>-pause.md` được coi là *paused*: phiên gốc chỉ chịu luật idle; subagent, Law #5, file review, state của Orchestrator và cổng chuyển `Status:` vẫn bị khoá.
- **Trade-off:** Opt-out bằng env là tiện ích cho người dùng, không phải ranh giới chống agent cố ý sửa file settings của harness cho phiên *sau* (rủi ro còn lại, ghi trong `spec/TOOL_POLICY.md`). Paused giảm bảo vệ cơ học cho phiên gốc; drift rule của `resume.mjs` và fingerprint review sẽ lộ mọi sửa ngoài lane.
- **Split:** (a)(b) cùng các Minor từ review Plan 01 (đường dẫn bundle chưa rewrite khi export, khối generic, `--clean-loose-skills` xoá nhầm skill cùng tên, test symlink/timing, test `normalize` chỉ chạy được trên Windows) tách thành `plans/04-guardrail-ergonomics.md` theo Plan Size Guard (Plan 02 đã 13 AC); (c) vào Plan 03 (gắn với `resume.mjs`). Thứ tự chạy: 01 → 02 → 04 → 03 (Plan 03 bump `2.2.0` nên đi cuối).
