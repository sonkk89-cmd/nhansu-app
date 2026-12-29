import { canHrDelete, canHrInput, canHrView, defaultPermissions, normalizePermissions, requireHrDelete, requireHrInput, requireHrView } from "./authorization.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const admin = createClient(SUPABASE_URL, SERVICE, { auth: { persistSession: false } });
const allowed = new Set([
  "https://sonkk89-cmd.github.io",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
]);
const headers = (origin: string | null) => ({
  "Access-Control-Allow-Origin": origin && allowed.has(origin) ? origin : "https://sonkk89-cmd.github.io",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Vary": "Origin",
  "Content-Type": "application/json; charset=utf-8",
});
const reply = (data: unknown, status = 200, origin: string | null = null) =>
  new Response(JSON.stringify(data), { status, headers: headers(origin) });
const fail = (message: string, status = 400, origin: string | null = null) => reply({ error: message }, status, origin);
const roleSet = new Set(["admin", "editor", "viewer", "production_editor"]);
const requireRole = (u: { role: string }, roles: string[]) => {
  if (!roles.includes(u.role)) throw Object.assign(new Error("Bạn không có quyền thực hiện thao tác này"), { status: 403 });
};
const usernameEmail = (name: string) => `${name.toLowerCase()}@hr.internal`;
const countRows = async (table: string, query: (q: any) => any = q => q) => {
  const { count, error } = await query(admin.from(table).select("*", { count: "exact", head: true }));
  if (error) throw error;
  return count || 0;
};
async function currentUser(req: Request) {
  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) throw Object.assign(new Error("Chưa đăng nhập"), { status: 401 });
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) throw Object.assign(new Error("Phiên đăng nhập hết hạn"), { status: 401 });
  const { data: profile, error: pe } = await admin.from("hr_users").select("id,username,name,role,hr_view,hr_input,hr_full").eq("id", data.user.id).maybeSingle();
  if (pe || !profile) throw Object.assign(new Error("Tài khoản chưa được cấp quyền trong hệ thống nhân sự"), { status: 403 });
  return profile as { id: string; username: string; name: string; role: string; hr_view: boolean; hr_input: boolean; hr_full: boolean };
}
async function fetchAllLeaves(columns = "*") {
  const rows: any[] = [];
  const pageSize = 1000;
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await admin.from("leaves").select(columns).order("id", { ascending: true }).range(from, from + pageSize - 1);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < pageSize) break;
  }
  return rows.sort((a: any, b: any) =>
    String(a.date || "").localeCompare(String(b.date || "")) ||
    String(a.emp_id || "").localeCompare(String(b.emp_id || "")) ||
    Number(a.id || 0) - Number(b.id || 0)
  );
}
async function audit(username: string, action: string, detail: string) {
  const { error } = await admin.from("audit").insert({ username, action, detail });
  if (error) throw error;
}
const norm = (v: unknown) => String(v ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[đĐ]/g, "d").toLowerCase().trim();
function dateValue(v: unknown) {
  if (v === "" || v == null) return "";
  if (typeof v === "number" && Number.isFinite(v)) return new Date(Math.round((v - 25569) * 864e5)).toISOString().slice(0, 10);
  const s = String(v).trim(), m = s.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/);
  const iso = m ? `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}` : (/^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : "");
  if (!iso) return "";
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : "";
}
async function fetchLiveCheckins(date: string, employeeIds: string[], workShift: string) {
  // Accept Cookie or Set-Cookie input, but forward only cookie pairs, never Set-Cookie attributes.
  const cookie = (Deno.env.get("ILSUNGTECH_COOKIE") || "")
    .replace(/^\s*(?:Set-)?Cookie:\s*/i, "")
    .replace(/[\r\n]+/g, " ")
    .replace(/;\s*(?:expires=[^;]*|max-age=\d+|httponly|secure|path=[^;]*|samesite=[^;]*|domain=[^;]*)/gi, "")
    .replace(/;\s*$/g, "")
    .trim();
  const csrfToken = (Deno.env.get("ILSUNGTECH_CSRF_TOKEN") || "")
    .replace(/^\s*X-Frappe-Csrf-Token:\s*/i, "")
    .trim();
  if (!cookie) throw Object.assign(new Error("Chưa cấu hình kết nối hệ thống chấm công (ILSUNGTECH_COOKIE)"), { status: 503 });
  const baseUrl = (Deno.env.get("ILSUNGTECH_BASE_URL") || "https://next.il-sungtech.com").replace(/\/+$/, "");
  const body = new URLSearchParams({
    target_date: date,
    shift_type: "",
    work_shift: workShift,
    departments: "[]",
    include_completed_for_closed_sessions: "1",
    force_refresh: "0",
  });
  const headers: Record<string, string> = {
    "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
    "Accept": "application/json",
    "Cookie": cookie,
    "Origin": baseUrl,
    "Referer": `${baseUrl}/desk/visitor-management/daily-manpower-control`,
    "X-Frappe-Cmd": "",
    "X-Requested-With": "XMLHttpRequest",
  };
  if (csrfToken) headers["X-Frappe-Csrf-Token"] = csrfToken;
  let response: Response;
  try {
    response = await fetch(`${baseUrl}/api/method/ilsungtech_erp.timesheet_calculator.get_headcount_stats`, {
      method: "POST", headers, body: body.toString(), signal: AbortSignal.timeout(25000),
    });
  } catch {
    throw Object.assign(new Error("Không kết nối được hệ thống chấm công nội bộ"), { status: 502 });
  }
  if (!response.ok) {
    let detail = `Hệ thống chấm công trả về HTTP ${response.status}`;
    let upstreamText = "", exceptionType = "";
    try {
      const raw = (await response.text()).slice(0, 2000);
      upstreamText = raw.toLowerCase();
      const parsed = JSON.parse(raw);
      exceptionType = String(parsed?.exc_type || parsed?.exception || "").split(":")[0]
        .replace(/[^A-Za-z0-9_.]/g, "").slice(0, 80);
    } catch { /* keep only status if ERP did not return JSON */ }
    if (exceptionType) detail += ` (${exceptionType})`;
    if (response.status === 400) {
      detail += ". ERP từ chối tham số yêu cầu; cần đối chiếu payload với request gốc trên trang chấm công.";
    } else if (response.status === 401) {
      detail += ". ERP không xác thực phiên; kiểm tra Cookie và CSRF token được lấy từ cùng phiên đăng nhập.";
    } else if (response.status === 403) {
      if (/csrf/.test(upstreamText) || /csrf/i.test(exceptionType)) {
        detail += ". ERP báo CSRF không hợp lệ; lấy lại Cookie và X-Frappe-Csrf-Token trong cùng một phiên đăng nhập.";
      } else if (/permission|not permitted|not allowed|forbidden|insufficient rights/.test(upstreamText) || /permission/i.test(exceptionType)) {
        detail += ". ERP từ chối quyền của API hoặc dữ liệu mà API truy cập; việc mở được màn hình chưa xác nhận API này có cùng quyền.";
      } else if (/login|session|authentication|unauthorized/.test(upstreamText) || /auth/i.test(exceptionType)) {
        detail += ". ERP không chấp nhận phiên đăng nhập; cập nhật Cookie và CSRF token mới từ cùng phiên.";
      } else {
        detail += ". ERP từ chối request; cần đối chiếu request này với request gốc của màn hình chấm công.";
      }
    }
    const requestId = response.headers.get("x-frappe-request-id");
    if (requestId) detail += ` (Mã yêu cầu ERP: ${requestId})`;
    throw Object.assign(new Error(detail), { status: 502 });
  }
  let payload: any;
  try { payload = await response.json(); }
  catch { throw Object.assign(new Error("Phiên nguồn có thể hết hạn hoặc phản hồi không phải JSON"), { status: 502 }); }
  const list = payload?.message?.total_list;
  if (!Array.isArray(list)) throw Object.assign(new Error("Phản hồi hệ thống chấm công không có danh sách nhân viên"), { status: 502 });
  const allowedIds = new Set(employeeIds);
  const rows = list.map((e: any) => ({
    emp_id: String(e.employee ?? "").trim(),
    emp_name: String(e.employee_name ?? "").trim(),
    department: String(e.department ?? "").trim(),
    shift: String(e.custom_shift ?? "").trim(),
    first_checkin_time: e.first_checkin_time || "",
    operation: String(e.operation ?? "").trim(),
  })).filter((e: any) => e.emp_id && allowedIds.has(e.emp_id));
  const checkedIn = rows.filter((e: any) => Boolean(e.first_checkin_time)).length;
  return { date, work_shift: workShift, rows, total: rows.length, checkedIn, noCheckin: rows.length - checkedIn, fetched_at: new Date().toISOString() };
}
async function validateImport(body: any) {
  const [er, leaveRows] = await Promise.all([
    admin.from("employees").select("*"),
    fetchAllLeaves("emp_id,date"),
  ]);
  if (er.error) throw er.error;
  const employees = er.data || [], existing = new Map(employees.map((e: any) => [e.id, e]));
  const lines = new Set(employees.map((e: any) => e.line).filter(Boolean));
  const vendors = new Set(employees.map((e: any) => e.vendor).filter(Boolean));
  const leaveKeys = new Set(leaveRows.map((l: any) => `${l.emp_id}|${l.date}`));
  const R: any = Object.fromEntries(["adds", "res", "leaves"].map(k => [k, { total: 0, rows: [], errors: [], warnings: [], skipped: 0 }]));
  const SHIFTS = ["A", "C", "HC"], TYPES = ["Chính thức", "Thời vụ", "Sinh viên"], CODES = ["P", "P/2", "RCC", "SO", "TN", "VS", "R", "TD", "O", "NC", "T", "ĐM", "Stop"];
  const today = new Date().toISOString().slice(0, 10), in30 = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
  const err = (k: string, row: number, msg: string) => R[k].errors.push({ row, msg });
  const warn = (k: string, row: number, msg: string) => R[k].warnings.push({ row, msg });
  for (const { row, v } of body.adds || []) {
    const id = String(v?.[0] ?? "").trim(); if (/^VD/i.test(id)) { R.adds.skipped++; continue; } R.adds.total++;
    const name = String(v?.[1] ?? "").trim(), joined = dateValue(v?.[2]), shift = SHIFTS.find(x => norm(x) === norm(v?.[3])), type = TYPES.find(x => norm(x) === norm(v?.[4]));
    const vendor = String(v?.[5] ?? "").trim(), line = String(v?.[6] ?? "").trim(), manager = String(v?.[8] ?? "").trim();
    if (!id) { err("adds", row, "Thiếu Mã NV"); continue; }
    if (!name) { err("adds", row, `Mã ${id}: thiếu Họ tên`); continue; }
    if (!joined) { err("adds", row, `Mã ${id}: Ngày vào trống hoặc sai định dạng`); continue; }
    if (!shift) { err("adds", row, `Mã ${id}: Ca không hợp lệ (A, C, HC)`); continue; }
    if (!type) { err("adds", row, `Mã ${id}: Loại nhân lực không hợp lệ`); continue; }
    if (!line) { err("adds", row, `Mã ${id}: thiếu Line`); continue; }
    if (existing.has(id)) { err("adds", row, `Mã ${id}: đã có trong hệ thống`); continue; }
    if (!lines.has(line)) warn("adds", row, `Mã ${id}: Line "${line}" chưa từng có trong hệ thống`);
    if (type === "Thời vụ" && !vendor) warn("adds", row, `Mã ${id}: Thời vụ nhưng chưa ghi Vendor`);
    else if (vendor && !vendors.has(vendor)) warn("adds", row, `Mã ${id}: Vendor "${vendor}" chưa từng có trong hệ thống`);
    if (!manager) warn("adds", row, `Mã ${id}: chưa có tên quản lý (Leader)`);
    if (joined > in30) warn("adds", row, `Mã ${id}: ngày vào ở xa trong tương lai`);
    const rec = { id, name, joined, shift, type, vendor, line, title: String(v?.[7] ?? "").trim(), manager, gender: String(v?.[9] ?? "").trim() };
    R.adds.rows.push(rec); existing.set(id, { ...rec, status: "active" });
  }
  const seenR = new Set<string>();
  for (const { row, v } of body.res || []) {
    const id = String(v?.[0] ?? "").trim(); if (/^VD/i.test(id)) { R.res.skipped++; continue; } R.res.total++;
    const date = dateValue(v?.[1]), e: any = existing.get(id);
    if (!id) { err("res", row, "Thiếu Mã NV"); continue; }
    if (!e) { err("res", row, `Mã ${id}: không có trong hệ thống`); continue; }
    if (e.status !== "active" || seenR.has(id)) { err("res", row, `Mã ${id}: đã nghỉ việc hoặc nhập trùng`); continue; }
    if (!date) { err("res", row, `Mã ${id}: Ngày nghỉ trống hoặc sai định dạng`); continue; }
    if (e.joined && date < e.joined) warn("res", row, `Mã ${id}: ngày nghỉ trước ngày vào làm`);
    if (date > in30) warn("res", row, `Mã ${id}: ngày nghỉ ở xa trong tương lai`);
    R.res.rows.push({ id, date, reason: String(v?.[2] ?? "").trim() }); seenR.add(id); existing.set(id, { ...e, status: "resigned", resign_date: date });
  }
  const seenL = new Set<string>();
  for (const { row, v } of body.leaves || []) {
    const id = String(v?.[1] ?? "").trim(); if (/^VD/i.test(id)) { R.leaves.skipped++; continue; } R.leaves.total++;
    const date = dateValue(v?.[0]), e: any = existing.get(id), code = CODES.find(x => norm(x) === norm(v?.[2]));
    if (!id) { err("leaves", row, "Thiếu Mã NV"); continue; }
    if (!e) { err("leaves", row, `Mã ${id}: không có trong hệ thống`); continue; }
    if (!date) { err("leaves", row, `Mã ${id}: Ngày trống hoặc sai định dạng`); continue; }
    if (!code) { err("leaves", row, `Mã ${id}: Loại nghỉ không hợp lệ`); continue; }
    const key = `${id}|${date}`;
    if (seenL.has(key) || leaveKeys.has(key)) { R.leaves.skipped++; warn("leaves", row, `Mã ${id} ngày ${date}: đã có, bỏ qua`); continue; }
    if (e.joined && date < e.joined) warn("leaves", row, `Mã ${id}: ngày nghỉ trước ngày vào làm`);
    if (e.status === "resigned" && e.resign_date && date > e.resign_date) warn("leaves", row, `Mã ${id}: ngày nghỉ sau ngày nghỉ việc`);
    if (date > in30) warn("leaves", row, `Mã ${id}: ngày nghỉ ở xa trong tương lai`);
    R.leaves.rows.push({ id, date, code, reason: String(v?.[3] ?? "").trim() }); seenL.add(key);
  }
  return R;
}

Deno.serve(async req => {
  const origin = req.headers.get("origin");
  if (req.method === "OPTIONS") return new Response("ok", { headers: headers(origin) });
  try {
    const url = new URL(req.url), route = url.pathname.split("/hr-api")[1] || "/", method = req.method;
    if (method === "POST" && route === "/api/register") {
      const body = await req.json().catch(() => ({}));
      const username = String(body.username || "").trim().toLowerCase();
      const name = String(body.name || "").trim();
      const password = String(body.password || "");
      if (!/^[a-z0-9_.-]{3,30}$/.test(username)) return fail("Tên đăng nhập phải từ 3–30 ký tự và chỉ gồm chữ, số, dấu chấm, gạch dưới hoặc gạch ngang", 400, origin);
      if (name.length < 2 || name.length > 80) return fail("Họ tên phải từ 2 đến 80 ký tự", 400, origin);
      if (password.length < 8 || password.length > 72) return fail("Mật khẩu phải từ 8 đến 72 ký tự", 400, origin);
      const { data: existingUsers, error: listError } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
      if (listError) throw listError;
      const email = usernameEmail(username);
      const existingProfile = await admin.from("hr_users").select("id,username").limit(1000);
      if (existingProfile.error) throw existingProfile.error;
      if ((existingProfile.data || []).some((x: any) => String(x.username).toLowerCase() === username)) return fail("Tên đăng nhập đã được sử dụng", 409, origin);
      const oldAuth = (existingUsers.users || []).find((x: any) => String(x.email || "").toLowerCase() === email);
      if (oldAuth?.app_metadata?.registration_status === "pending") return reply({ ok: true, message: "Yêu cầu đăng ký của bạn đã được gửi. Vui lòng chờ Admin xét duyệt." }, 200, origin);
      if (oldAuth) return fail("Tên đăng nhập đã tồn tại hoặc cần Admin kiểm tra", 409, origin);
      const ip = req.headers.get("cf-connecting-ip") || (req.headers.get("x-forwarded-for") || "").split(",")[0].trim();
      let ipHash = "";
      if (ip) { const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ip)); ipHash = Array.from(new Uint8Array(digest)).map(x => x.toString(16).padStart(2, "0")).join(""); }
      if (ipHash) {
        const recent = (existingUsers.users || []).filter((x: any) => x.app_metadata?.registration_status === "pending" && x.app_metadata?.registration_ip_hash === ipHash && Date.now() - Date.parse(x.app_metadata?.registration_requested_at || "") < 60 * 60 * 1000);
        if (recent.length >= 5) return fail("Bạn đã gửi quá nhiều yêu cầu. Vui lòng thử lại sau một giờ.", 429, origin);
      }
      const { error: createError } = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: name }, app_metadata: { registration_status: "pending", registration_ip_hash: ipHash, registration_requested_at: new Date().toISOString() } });
      if (createError) throw createError;
      return reply({ ok: true, message: "Đã gửi yêu cầu đăng ký. Tài khoản sẽ sử dụng được sau khi Admin xét duyệt." }, 200, origin);
    }
    if (method === "POST" && route === "/api/login") {
      const body = await req.json(), username = String(body.username || "").trim();
      if (!username || !body.password) return fail("Nhập tài khoản và mật khẩu", 400, origin);
      const client = createClient(SUPABASE_URL, ANON, { auth: { persistSession: false } });
      const loginEmail = username.includes("@") ? username.toLowerCase() : usernameEmail(username);
      const authResult = await client.auth.signInWithPassword({ email: loginEmail, password: String(body.password) });
      const data = authResult?.data;
      const error = authResult?.error;
      if (error || !data?.session || !data?.user) return fail("Không nhận được phiên đăng nhập từ Supabase Auth", 401, origin);
      const { data: profile } = await admin.from("hr_users").select("username,name,role").eq("id", data.user.id).maybeSingle();
      if (!profile) {
        if (data.user.app_metadata?.registration_status === "pending") return fail("Tài khoản đang chờ Admin xét duyệt. Bạn sẽ đăng nhập được sau khi yêu cầu được duyệt.", 403, origin);
        return fail("Tài khoản chưa được cấp quyền trong hệ thống nhân sự", 403, origin);
      }
      return reply({ ok: true, token: data.session.access_token, user: profile }, 200, origin);
    }
    const user = await currentUser(req);
    // Production bridge: authenticate with Supabase, enforce SX permissions,
    // then forward only allowlisted actions to the existing Apps Script.
    if (method === "POST" && route === "/api/production/verify") {
      return reply({ ok: true, me: user }, 200, origin);
    }
    if (method === "POST" && route.startsWith("/api/production/")) {
      const action = decodeURIComponent(route.slice("/api/production/".length));
      const readActions = new Set(["getInit", "getOutput", "getNhanLuc", "getTargets", "getHandover"]);
      const writeActions = new Set(["saveOutput", "saveTargets", "saveNhanLuc", "removeNhanLuc", "saveHandover"]);
      if (!readActions.has(action) && !writeActions.has(action)) return fail("Không tìm thấy chức năng sản xuất", 404, origin);
      const { data: sxProfile, error: sxError } = await admin.from("hr_users")
        .select("sx_view,sx_input,sx_full,role").eq("id", user.id).maybeSingle();
      if (sxError) throw sxError;
      if (!sxProfile) return fail("Không tìm thấy quyền sản xuất của tài khoản", 403, origin);
      const canView = sxProfile.role === "admin" || sxProfile.sx_full === true || sxProfile.sx_view === true;
      const canInput = sxProfile.role === "admin" || sxProfile.sx_full === true || sxProfile.sx_input === true;
      if (readActions.has(action) && !canView) return fail("Tài khoản chưa được cấp quyền xem sản xuất", 403, origin);
      if (writeActions.has(action) && !canInput) return fail("Tài khoản chưa được cấp quyền nhập liệu sản xuất", 403, origin);
      const body = await req.json().catch(() => ({}));
      const args = Array.isArray(body.args) ? body.args : [];
      const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
      if (!token) return fail("Chưa đăng nhập", 401, origin);
      const gasUrl = "https://script.google.com/macros/s/AKfycbza8ZlQlyTrq3_0eN746sfflzP1LlkOodJCu37qwn5N420ixuSt2aZf3_l5VfU8478jgw/exec";
      let gasResponse: Response;
      try {
        gasResponse = await fetch(gasUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, args, token }),
          redirect: "follow",
          signal: AbortSignal.timeout(30000),
        });
      } catch {
        return fail("Không kết nối được Google Apps Script. Hãy kiểm tra bản triển khai Web App.", 502, origin);
      }
      const gasText = await gasResponse.text().catch(() => "");
      let gasPayload: any = null;
      try { gasPayload = gasText ? JSON.parse(gasText) : null; } catch { gasPayload = null; }
      if (!gasResponse.ok) {
        const contentType = gasResponse.headers.get("content-type") || "";
        let finalHost = "không xác định";
        try { finalHost = new URL(gasResponse.url).host; } catch { /* keep fallback */ }
        let detail = String(gasPayload?.error || "").trim();
        if (!detail && gasText) {
          const titleMatch = gasText.match(new RegExp("<title[^>]*>([\\s\\S]*?)</title>", "i"));
          const title = titleMatch?.[1]?.replace(/<[^>]*>/g, " ").replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/\\s+/g, " ").trim() || "";
          const bodyMatch = gasText.match(new RegExp("<body[^>]*>([\\s\\S]*?)</body>", "i"));
          const body = bodyMatch?.[1] || gasText;
          const readable = body.replace(new RegExp("<(script|style)[^>]*>[\\s\\S]*?</\\1>", "gi"), " ").replace(/<[^>]*>/g, " ").replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&#39;/gi, "'").replace(/&quot;/gi, '"' ).replace(/\\s+/g, " ").trim().slice(0, 360);
          detail = [title, readable].filter(Boolean).join(" — ");
        }
        if (!detail) detail = gasText ? gasText.slice(0, 300).replace(/\\s+/g, " ") : "Phản hồi rỗng";
        return reply({
          ok: false,
          error: "Google Apps Script trả HTTP " + gasResponse.status + " từ " + finalHost + ": " + detail + " (Content-Type: " + (contentType || "không có") + ")",
          status: gasResponse.status, contentType, finalUrl: gasResponse.url || ""
        }, 200, origin);
      }
      if (!gasPayload || gasPayload.ok !== true) {
        let detail = String(gasPayload?.error || "").trim();
        const contentType = gasResponse.headers.get("content-type") || "";
        if (!detail && gasText) {
          if (/html/i.test(contentType) || /^\\s*<!doctype html|^\\s*<html/i.test(gasText)) {
            const titleMatch = gasText.match(new RegExp("<title[^>]*>([\\\\s\\\\S]*?)</title>", "i"));
            const bodyMatch = gasText.match(new RegExp("<body[^>]*>([\\\\s\\\\S]*?)</body>", "i"));
            const title = titleMatch?.[1] || "";
            const htmlBody = bodyMatch?.[1] || gasText;
            const readable = htmlBody
              .replace(new RegExp("<(script|style)[^>]*>[\\\\s\\\\S]*?</(script|style)>", "gi"), " ")
              .replace(new RegExp("<[^>]*>", "g"), " ")
              .replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&")
              .replace(/&quot;/gi, '"').replace(/&#39;|&#x27;/gi, "'")
              .replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
              .replace(/\\\\s+/g, " ").trim().slice(0, 900);
            detail = [title.replace(new RegExp("<[^>]*>", "g"), " ").trim(), readable].filter(Boolean).join(" — ");
          } else {
            detail = gasText.slice(0, 900).replace(/\\\\s+/g, " ");
          }
        }
        if (!detail) detail = "Phản hồi rỗng hoặc không phải JSON";
        return reply({ ok: false, error: "Google Apps Script: " + detail, status: gasPayload?.status || 502, contentType }, 200, origin);
      }
      return reply({ ok: true, data: gasPayload.data }, 200, origin);
    }
    if (method === "POST" && route === "/api/account/change-password") {
      const body = await req.json().catch(() => ({}));
      const currentPassword = String(body.currentPassword ?? "");
      const newPassword = String(body.newPassword ?? "");
      const confirmPassword = String(body.confirmPassword ?? "");
      if (!currentPassword) return fail("Nhập mật khẩu hiện tại", 400, origin);
      if (newPassword.length < 8) return fail("Mật khẩu mới cần tối thiểu 8 ký tự", 400, origin);
      if (newPassword !== confirmPassword) return fail("Mật khẩu nhập lại chưa khớp", 400, origin);
      if (newPassword === currentPassword) return fail("Mật khẩu mới phải khác mật khẩu hiện tại", 400, origin);
      const email = user.username.includes("@") ? user.username.toLowerCase() : usernameEmail(user.username);
      const verifier = createClient(SUPABASE_URL, ANON, { auth: { persistSession: false } });
      const verified = await verifier.auth.signInWithPassword({ email, password: currentPassword });
      if (verified.error || !verified.data?.user || verified.data.user.id !== user.id) {
        return fail("Mật khẩu hiện tại không đúng", 400, origin);
      }
      const { error } = await admin.auth.admin.updateUserById(user.id, { password: newPassword });
      if (error) return fail("Supabase không chấp nhận mật khẩu mới. Hãy kiểm tra độ dài và thử lại.", 400, origin);
      let warning = "";
      const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
      try {
        const { error: revokeError } = await admin.auth.admin.signOut(token);
        if (revokeError) warning = "Một số phiên khác có thể còn hiệu lực đến khi access token hết hạn.";
      } catch { warning = "Một số phiên khác có thể còn hiệu lực đến khi access token hết hạn."; }
      try { await audit(user.username, "password_change", "Tai khoan tu doi mat khau"); }
      catch { warning = (warning ? warning + " " : "") + "Chưa ghi được nhật ký thao tác."; }
      return reply({ ok: true, warning }, 200, origin);
    }
    if (route === "/api/erp/identity-cards" && method === "GET") {
      requireHrView(user);
      const { data, error } = await admin.schema("public").from("employee_identity_cards")
        .select("employee_code,identity_card,erp_updated_at,synced_at")
        .order("employee_code", { ascending: true });
      if (error) throw error;
      return reply({ rows: data || [] }, 200, origin);
    }
    if (route === "/api/erp/identity-cards/sync" && method === "POST") {
      requireRole(user, ["admin"]);
      const authorization = (Deno.env.get("ERP_API_AUTHORIZATION") || "").trim();
      if (!authorization) return fail("Chưa cấu hình ERP_API_AUTHORIZATION trên Edge Function hr-api", 503, origin);
      const bearerToken = authorization.replace(/^(?:Authorization:\s*)?(?:Bearer\s+)+/i, "").trim();
      if (!bearerToken) return fail("ERP_ATTENDANCE_AUTHORIZATION không hợp lệ", 503, origin);
      const authHeader = "Bearer " + bearerToken;
      const pageSize = 100;
      const allRows: any[] = [];
      let totalRows = 0;
      for (let page = 0; page < 100; page++) {
        const sqlParams = [
          { ParamName: "Action", ParamValue: "Select" },
          { ParamName: "AreaCode", ParamValue: "BNI" },
          { ParamName: "Status", ParamValue: "AL" },
          { ParamName: "DepartmentID", ParamValue: "0" },
          { ParamName: "Vendor", ParamValue: "-1" },
          { ParamName: "Page", ParamValue: String(page) },
          { ParamName: "PageSize", ParamValue: String(pageSize) },
          { ParamName: "searchValue", ParamValue: "" }
        ];
        const payload = {
          model: {
            ExecuteUrl: "EXECUTETABLE/STOREDNAME/SQLPARAMS",
            filterString: "",
            sql: "",
            storedName: "[dbo].[HR_spEmployees]",
            strConnection: ""
          },
          sqlParams: {
            Action: { sqlParams }
          }
        };
        let response: Response;
        try {
          response = await fetch("https://api.il-sungtech.com/SqlProvider", {
            method: "POST",
            headers: {
              "Authorization": authHeader,
              "Content-Type": "application/json",
              "Accept": "application/json"
            },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(30000)
          });
        } catch {
          throw Object.assign(new Error("Không kết nối được API ERP SqlProvider"), { status: 502 });
        }
        if (!response.ok) {
          const detail = (await response.text().catch(() => "")).slice(0, 500);
          throw Object.assign(new Error(`ERP SqlProvider trả về HTTP ${response.status}${detail ? ": " + detail : ""}`), { status: 502 });
        }
        const result: any = await response.json();
        if (result?.success !== true) {
          throw Object.assign(new Error(String(result?.message || "ERP không trả dữ liệu thành công")), { status: 502 });
        }
        const rows = Array.isArray(result.data) ? result.data : Array.isArray(result.Data) ? result.Data : [];
        if (!page) totalRows = Number(result.totalRows || result.rowAffected || rows.length);
        allRows.push(...rows);
        if (!rows.length || allRows.length >= totalRows || rows.length < pageSize) break;
      }
      if (!allRows.length && totalRows > 0) throw Object.assign(new Error("ERP báo có dữ liệu nhưng không trả danh sách nhân viên"), { status: 502 });
      const mapped = allRows.map((row: any) => ({
        employee_code: String(row.EmployeeCode ?? "").trim(),
        identity_card: String(row.IdentityCard ?? "").trim(),
        erp_updated_at: row.UpdatedAt || row.ModifiedDate || null,
        synced_at: new Date().toISOString()
      })).filter((row: any) => row.employee_code && row.identity_card);
      const unique = new Map<string, any>();
      for (const row of mapped) unique.set(row.employee_code, row);
      const records = [...unique.values()];
      if (records.length) {
        const { error } = await admin.schema("public").from("employee_identity_cards")
          .upsert(records, { onConflict: "employee_code" });
        if (error) throw error;
      }
      await audit(user.username, "erp_identity_cards_sync", `Đồng bộ CCCD ERP: nhận ${allRows.length}/${totalRows} nhân viên, lưu ${records.length}, thiếu CCCD ${allRows.length - mapped.length}`);
      return reply({
        ok: true,
        saved: records.length,
        erpTotal: totalRows || allRows.length,
        received: allRows.length,
        missingIdentityCard: allRows.length - mapped.length
      }, 200, origin);
    }
    if (method === "GET" && route === "/api/database-usage") {
      requireRole(user, ["admin"]);
      const { data, error } = await admin.rpc("hr_database_usage");
      if (error) throw error;
      const usedBytes = Number(data || 0);
      const limitBytes = 500 * 1024 * 1024;
      return reply({
        usedBytes,
        limitBytes,
        remainingBytes: Math.max(0, limitBytes - usedBytes),
        usagePercent: Math.round((usedBytes / limitBytes) * 1000) / 10,
        plan: "Free",
        metric: "database",
        measuredAt: new Date().toISOString()
      }, 200, origin);
    }
    if (method === "POST" && route === "/api/maternity") {
      requireHrInput(user);
      const b = await req.json().catch(() => ({}));
      const empId = String(b.emp_id || "").trim();
      const startDate = dateValue(b.start_date);
      const birthDate = dateValue(b.birth_date);
      const birthOrder = Number(b.birth_order);
      const childCount = Number(b.child_count);
      const hasLivingChild = birthOrder === 2;
      if (!empId || !startDate || !birthDate) return fail("Chọn nhân viên, ngày sinh con và ngày bắt đầu nghỉ sinh hợp lệ", 400, origin);
      if (![1, 2, 3].includes(birthOrder)) return fail("Thứ tự sinh không hợp lệ", 400, origin);
      if (!Number.isInteger(childCount) || childCount < 1 || childCount > 10) return fail("Số con trong lần sinh phải từ 1 đến 10", 400, origin);
      const { data: employee, error: employeeError } = await admin.from("employees")
        .select("id,name,gender,status").eq("id", empId).maybeSingle();
      if (employeeError) throw employeeError;
      if (!employee || employee.status !== "active") return fail("Nhân viên không còn trong danh sách đang làm việc", 404, origin);
      if (norm(employee.gender) && norm(employee.gender) !== "nu") return fail("Chỉ ghi nhận nghỉ sinh cho nhân viên nữ", 400, origin);
      const birth = new Date(birthDate + "T00:00:00Z");
      const earliestMonth = birth.getUTCMonth() - 2;
      const earliestYear = birth.getUTCFullYear() + Math.floor(earliestMonth / 12);
      const earliestIndex = ((earliestMonth % 12) + 12) % 12;
      const earliestDay = Math.min(birth.getUTCDate(), new Date(Date.UTC(earliestYear, earliestIndex + 1, 0)).getUTCDate());
      const earliestStart = new Date(Date.UTC(earliestYear, earliestIndex, earliestDay)).toISOString().slice(0, 10);
      if (startDate < earliestStart) return fail("Ngày bắt đầu nghỉ trước ngày sinh không được sớm quá 2 tháng", 400, origin);
      const durationMonths = (birthOrder === 2 && birthDate >= "2026-07-01" ? 7 : 6) + childCount - 1;
      const start = new Date(startDate + "T00:00:00Z");
      const targetMonth = start.getUTCMonth() + durationMonths;
      const targetYear = start.getUTCFullYear() + Math.floor(targetMonth / 12);
      const month = ((targetMonth % 12) + 12) % 12;
      const lastDay = new Date(Date.UTC(targetYear, month + 1, 0)).getUTCDate();
      const returnDate = new Date(Date.UTC(targetYear, month, Math.min(start.getUTCDate(), lastDay))).toISOString().slice(0, 10);
      const { data: existing, error: existingError } = await admin.from("maternity_leaves")
        .select("id,return_date").eq("emp_id", empId).eq("status", "active").maybeSingle();
      if (existingError) throw existingError;
      if (existing && String(existing.return_date) > startDate) return fail("Nhân viên đang có hồ sơ nghỉ sinh chưa kết thúc", 409, origin);
      if (existing) {
        const { error } = await admin.from("maternity_leaves").update({ status: "completed" }).eq("id", existing.id);
        if (error) throw error;
      }
      const { data, error } = await admin.from("maternity_leaves").insert({
        emp_id: empId, emp_name: employee.name || "", start_date: startDate, birth_date: birthDate,
        birth_order: birthOrder, child_count: childCount, has_living_child: hasLivingChild,
        duration_months: durationMonths, return_date: returnDate, status: "active",
        created_by: user.username
      }).select("*").single();
      if (error) throw error;
      await audit(user.username, "maternity_leave", `${empId} - ${employee.name}: nghỉ sinh từ ${startDate} đến ${returnDate} (${durationMonths} tháng)`);
      return reply(data, 201, origin);
    }
    if (method === "POST" && route === "/api/maternity/restore") {
      requireHrInput(user);
      const b = await req.json().catch(() => ({}));
      const id = Number(b.id);
      if (!Number.isInteger(id) || id <= 0) return fail("Mã hồ sơ nghỉ sinh không hợp lệ", 400, origin);
      const { data, error } = await admin.from("maternity_leaves")
        .update({ status: "cancelled" })
        .eq("id", id)
        .in("status", ["active", "completed"])
        .select("id,emp_id,emp_name")
        .maybeSingle();
      if (error) throw error;
      if (!data) return fail("Không tìm thấy hồ sơ còn hiệu lực để khôi phục", 404, origin);
      await audit(user.username, "maternity_restore", `${data.emp_id} - ${data.emp_name}: khôi phục nhân viên, hủy hiệu lực hồ sơ nghỉ sinh ${id}`);
      return reply({ ok: true, restored: data }, 200, origin);
    }
    if (method === "GET" && route === "/api/org-chart-tree") {
      requireHrView(user);
      const { data, error } = await admin.from("org_chart_tree").select("id,nodes,updated_at,updated_by").eq("id", 1).maybeSingle();
      if (error) throw error;
      return reply({ row: data || null }, 200, origin);
    }
    if (method === "POST" && route === "/api/org-chart-tree") {
      requireRole(user, ["admin"]);
      const body = await req.json().catch(() => ({}));
      const nodes = body?.nodes;
      if (!Array.isArray(nodes) || nodes.length > 5000) return fail("Dữ liệu sơ đồ không hợp lệ hoặc vượt quá 5000 ô", 400, origin);
      const ids = new Set<string>();
      for (const node of nodes) {
        if (!node || typeof node !== "object" || node.id == null || !String(node.id).trim() || typeof node.name !== "string" || node.name.length > 300) return fail("Một ô trong sơ đồ thiếu mã hoặc tên không hợp lệ", 400, origin);
        const id = String(node.id);
        if (ids.has(id)) return fail("Sơ đồ có mã ô bị trùng: " + id, 400, origin);
        ids.add(id);
      }
      for (const node of nodes) {
        if (node.parentId != null && String(node.parentId) !== "" && !ids.has(String(node.parentId))) return fail("Sơ đồ có ô cha không tồn tại: " + String(node.parentId), 400, origin);
      }
      const visited = new Set<string>();
      const byId = new Map(nodes.map((node: any) => [String(node.id), node]));
      for (const node of nodes) {
        let cursor: any = node, chain = new Set<string>();
        while (cursor && cursor.parentId != null && String(cursor.parentId) !== "") {
          const id = String(cursor.id);
          if (chain.has(id)) return fail("Sơ đồ có vòng lặp cấp trên/cấp dưới", 400, origin);
          chain.add(id);
          cursor = byId.get(String(cursor.parentId));
        }
      }
      const { data: current, error: readError } = await admin.from("org_chart_tree").select("updated_at").eq("id", 1).maybeSingle();
      if (readError) throw readError;
      const expected = body.expected_updated_at == null ? null : String(body.expected_updated_at);
      if (!current && expected !== null) return fail("Sơ đồ trên máy chủ đã thay đổi. Hãy tải lại tab.", 409, origin);
      if (current && (expected === null || new Date(expected).getTime() !== new Date(current.updated_at).getTime())) return fail("Sơ đồ trên máy chủ đã thay đổi từ máy khác. Hãy tải lại tab trước khi lưu.", 409, origin);
      const row = { id: 1, nodes, updated_at: new Date().toISOString(), updated_by: user.username };
      let write;
      if (!current) write = await admin.from("org_chart_tree").insert(row).select("id,nodes,updated_at,updated_by").single();
      else write = await admin.from("org_chart_tree").update(row).eq("id", 1).eq("updated_at", current.updated_at).select("id,nodes,updated_at,updated_by").maybeSingle();
      if (write.error) {
        if (write.error.code === "23505") return fail("Sơ đồ vừa được tạo từ máy khác. Hãy tải lại tab.", 409, origin);
        throw write.error;
      }
      if (!write.data) return fail("Sơ đồ vừa được cập nhật từ máy khác. Hãy tải lại tab.", 409, origin);
      await audit(user.username, "org_chart_tree_save", "Lưu sơ đồ tổ chức thủ công · " + nodes.length + " ô");
      return reply({ ok: true, row: write.data }, 200, origin);
    }
    if (method === "GET" && route === "/api/org-chart") {
      requireHrView(user);
      const { data, error } = await admin.from("org_chart_assignments")
        .select("employee_id,manager_employee_id,position_title,department,sort_order,updated_at,updated_by")
        .order("department").order("sort_order").order("employee_id");
      if (error) throw error;
      return reply({ rows: data || [] }, 200, origin);
    }
    if (method === "POST" && route === "/api/org-chart") {
      requireRole(user, ["admin"]);
      const body = await req.json().catch(() => ({}));
      const employeeId = String(body.employee_id || "").trim();
      const managerId = String(body.manager_employee_id || "").trim() || null;
      const positionTitle = String(body.position_title || "").trim().slice(0, 120);
      const department = String(body.department || "").trim().slice(0, 120);
      const sortOrder = Number.isFinite(Number(body.sort_order)) ? Math.max(0, Math.min(999999, Math.trunc(Number(body.sort_order)))) : 0;
      if (!employeeId) return fail("Vui lòng chọn nhân viên", 400, origin);
      if (managerId === employeeId) return fail("Một nhân viên không thể quản lý chính mình", 400, origin);
      const { data: employees, error: employeeError } = await admin.from("employees").select("id").eq("status", "active");
      if (employeeError) throw employeeError;
      const activeIds = new Set((employees || []).map((e: any) => String(e.id)));
      if (!activeIds.has(employeeId)) return fail("Nhân viên không còn trạng thái đang làm", 400, origin);
      if (managerId && !activeIds.has(managerId)) return fail("Người quản lý phải là nhân viên đang làm", 400, origin);
      const { data: existing, error: existingError } = await admin.from("org_chart_assignments").select("employee_id,manager_employee_id");
      if (existingError) throw existingError;
      const managers = new Map((existing || []).map((r: any) => [String(r.employee_id), r.manager_employee_id ? String(r.manager_employee_id) : null]));
      managers.set(employeeId, managerId);
      let cursor: string | null = managerId;
      const visited = new Set([employeeId]);
      while (cursor) {
        if (visited.has(cursor)) return fail("Thiết lập này tạo vòng lặp cấp quản lý. Hãy chọn người quản lý khác.", 409, origin);
        visited.add(cursor);
        cursor = managers.get(cursor) || null;
      }
      const row = {
        employee_id: employeeId,
        manager_employee_id: managerId,
        position_title: positionTitle,
        department,
        sort_order: sortOrder,
        updated_at: new Date().toISOString(),
        updated_by: user.username,
      };
      const { error } = await admin.from("org_chart_assignments").upsert(row, { onConflict: "employee_id" });
      if (error) throw error;
      await audit(user.username, "org_chart_update", employeeId + (managerId ? " → " + managerId : " → cấp cao nhất") + " · " + department + " · " + positionTitle);
      return reply({ ok: true, row }, 200, origin);
    }
    if (method === "GET" && route === "/api/data") {
      requireHrView(user);
      const [a, r, leaveRows, maternityRows] = await Promise.all([
        admin.from("employees").select("*").eq("status", "active").order("id"),
        admin.from("employees").select("*").eq("status", "resigned").order("resign_date", { ascending: false }),
        fetchAllLeaves("*"),
        admin.from("maternity_leaves").select("*").order("start_date", { ascending: false }),
      ]);
      if (a.error || r.error || maternityRows.error) throw a.error || r.error || maternityRows.error;
      const rowE = (e: any) => [e.id,e.name,e.joined,e.shift,e.type,e.vendor,e.line,e.title,e.manager,e.gender,e.work_shift||null];
      const rowR = (e: any) => [e.id,e.name,e.joined,e.shift,e.type,e.vendor,e.line,e.resign_date,e.resign_reason,1,e.title,e.manager,e.gender,e.work_shift||null];
      const rowL = (e: any) => [e.emp_id,e.name,e.line,e.shift,e.type,e.code,e.reason,e.date];
      return reply({ me: { username: user.username, name: user.name, role: user.role, hr_view: user.hr_view === true, hr_input: user.hr_input === true, hr_full: user.hr_full === true }, E: (a.data||[]).map(rowE), R: (r.data||[]).map(rowR), L: leaveRows.map(rowL), M: maternityRows.data||[] }, 200, origin);
    }
    if (method === "POST" && route === "/api/leaves/cancel") {
      requireHrInput(user); const b = await req.json();
      const id=String(b.id||"").trim(), date=dateValue(b.date);
      if(!id||!date) return fail("Mã nhân viên hoặc ngày nghỉ không hợp lệ",400,origin);
      const {data,error}=await admin.from("leaves").delete().eq("emp_id",id).eq("date",date).select("emp_id").maybeSingle();
      if(error)throw error; if(!data)return fail("Không tìm thấy lượt nghỉ cần hủy",404,origin);
      await audit(user.username,"leave_cancel",`${id}: hủy lượt nghỉ ngày ${date} (chuyển thành Không nghỉ)`);
      return reply({ok:true},200,origin);
    }
    if (method === "POST" && route === "/api/leaves/update") {
      requireHrInput(user); const b = await req.json();
      const id=String(b.id||"").trim(), oldDate=dateValue(b.oldDate), date=dateValue(b.date);
      const code=["P","P/2","RCC","SO","TN","VS","R","TD","O","NC","T","ĐM","Stop"].find(x=>norm(x)===norm(b.code));
      if(!id||!oldDate||!date||!code) return fail("Mã nhân viên, ngày nghỉ hoặc loại nghỉ không hợp lệ",400,origin);
      const {data:existing,error:lookupError}=await admin.from("leaves").select("emp_id").eq("emp_id",id).eq("date",oldDate).maybeSingle();
      if(lookupError) throw lookupError; if(!existing) return fail("Không tìm thấy lượt nghỉ cần sửa",404,origin);
      if(date!==oldDate){const {data:duplicate,error:dupError}=await admin.from("leaves").select("emp_id").eq("emp_id",id).eq("date",date).maybeSingle(); if(dupError)throw dupError; if(duplicate)return fail("Nhân viên đã có lượt nghỉ trong ngày này",409,origin);}
      const reason=String(b.reason||"").trim();
      const {data,error}=await admin.from("leaves").update({date,code,reason}).eq("emp_id",id).eq("date",oldDate).select("emp_id").maybeSingle();
      if(error)throw error; if(!data)return fail("Không tìm thấy lượt nghỉ cần sửa",404,origin);
      await audit(user.username,"leave_update",`${id}: ${oldDate} → ${date} (${code})`); return reply({ok:true},200,origin);
    }
    if (method === "POST" && route === "/api/employees/transfer") {
      requireHrInput(user);
      const b = await req.json().catch(() => ({}));
      const id = String(b.id || "").trim(), date = dateValue(b.date), department = String(b.department || "").trim().slice(0, 120);
      if (!id || !date || !department) return fail("Nhân viên, ngày chuyển và bộ phận mới là bắt buộc", 400, origin);
      const { data, error } = await admin.from("employees")
        .update({ status: "transferred", transfer_date: date, transfer_department: department })
        .eq("id", id).eq("status", "active")
        .select("id,name,transfer_date,transfer_department").maybeSingle();
      if (error) throw error;
      if (!data) return fail("Không tìm thấy nhân viên đang làm; dữ liệu có thể đã được cập nhật trên máy khác", 409, origin);
      await audit(user.username, "employee_transfer", `${data.id} - ${data.name}: chuyển bộ phận ngày ${date} sang ${department}`);
      return reply({ ok: true, employee: data }, 200, origin);
    }
    if (method === "POST" && route === "/api/resignations/update") {
      requireHrInput(user); const b = await req.json();
      const id=String(b.id||"").trim(), date=dateValue(b.date), reason=String(b.reason||"").trim();
      if(!id||!date) return fail("Mã nhân viên hoặc ngày nghỉ không hợp lệ",400,origin);
      const {data,error}=await admin.from("employees").update({resign_date:date,resign_reason:reason}).eq("id",id).eq("status","resigned").select("id").maybeSingle();
      if(error)throw error; if(!data)return fail("Không tìm thấy nhân viên trong danh sách nghỉ việc",404,origin);
      await audit(user.username,"resignation_update",`${id}: ngày nghỉ ${date}`); return reply({ok:true},200,origin);
    }
    if (method === "POST" && route === "/api/employees/bulk-field") {
      requireHrInput(user);
      const b = await req.json();
      const field = String(b.field || "").trim();
      if (field === "work_shift_swap") {
        const { data, error } = await admin.rpc("hr_swap_employee_work_shifts");
        if (error) throw error;
        const dayToNight = Number(data?.dayToNight) || 0, nightToDay = Number(data?.nightToDay) || 0;
        const updated = Number(data?.updated) || 0;
        let warning = "";
        if (updated) {
          try { await audit(user.username, "employee_bulk_field_update", "Hoán đổi đồng thời Ca ngày ↔ Ca đêm; " + dayToNight + " ngày→đêm; " + nightToDay + " đêm→ngày; " + updated + " nhân viên"); }
          catch { warning = "Đã hoán đổi nhưng chưa ghi được nhật ký thao tác."; }
        }
        return reply({ ok: true, field, updated, dayToNight, nightToDay, warning }, 200, origin);
      }
      const fields: Record<string, string> = { line: "line", vendor: "vendor", manager: "manager", work_shift: "work_shift" };
      const column = Object.prototype.hasOwnProperty.call(fields, field) ? fields[field] : "";
      const oldValue = String(b.oldValue ?? "").trim(), newValue = String(b.newValue ?? "").trim();
      if (!column) return fail("Chỉ được cập nhật Line, Vendor, Quản lý hoặc Ca làm việc", 400, origin);
      if (!oldValue || !newValue) return fail("Chọn giá trị cũ và nhập giá trị mới", 400, origin);
      if (field === "work_shift" && !["Ca ngày", "Ca đêm"].includes(oldValue)) return fail("Ca làm việc cũ chỉ được là Ca ngày hoặc Ca đêm", 400, origin);
      if (field === "work_shift" && !["Ca ngày", "Ca đêm"].includes(newValue)) return fail("Ca làm việc mới chỉ được là Ca ngày hoặc Ca đêm", 400, origin);
      if (oldValue.length > 120 || newValue.length > 120) return fail("Giá trị không được vượt quá 120 ký tự", 400, origin);
      if (oldValue === newValue) return fail("Giá trị mới phải khác giá trị cũ", 400, origin);
      const { data, error } = await admin.from("employees").update({ [column]: newValue })
        .eq("status", "active").eq(column, oldValue).select("id");
      if (error) throw error;
      const updated = (data || []).length;
      let warning = "";
      if (updated) {
        try { await audit(user.username, "employee_bulk_field_update", column + ": " + oldValue + " -> " + newValue + "; " + updated + " nhan vien"); }
        catch { warning = "Đã cập nhật nhưng chưa ghi được nhật ký thao tác."; }
      }
      return reply({ ok: true, field, updated, oldValue, newValue, warning }, 200, origin);
    }
    if (method === "POST" && route === "/api/employees/bulk-line") {
      requireHrInput(user);
      const b = await req.json();
      const oldLine = String(b.oldLine || "").trim(), newLine = String(b.newLine || "").trim();
      if (!oldLine || !newLine) return fail("Chọn Line cũ và nhập Line mới", 400, origin);
      if (oldLine.length > 120 || newLine.length > 120) return fail("Tên Line không được vượt quá 120 ký tự", 400, origin);
      if (norm(oldLine) === norm(newLine)) return fail("Line mới phải khác Line cũ", 400, origin);
      const { data, error } = await admin.from("employees").update({ line: newLine })
        .eq("status", "active").eq("line", oldLine).select("id");
      if (error) throw error;
      const updated = (data || []).length;
      let warning = "";
      if (updated) {
        try { await audit(user.username, "employee_line_bulk_update", oldLine + " -> " + newLine + "; " + updated + " nhan vien"); }
        catch { warning = "Line đã đổi nhưng chưa ghi được nhật ký thao tác."; }
      }
      return reply({ ok: true, updated, oldLine, newLine, warning }, 200, origin);
    }
    if (method === "POST" && route === "/api/employees/update") {
      requireHrInput(user); const b = await req.json();
      const id = String(b.id || "").trim(), name = String(b.name || "").trim(), joinedRaw = String(b.joined || "").trim();
      const joined = joinedRaw ? dateValue(joinedRaw) : null;
      const shift = ["A", "C", "HC"].find(x => norm(x) === norm(b.shift));
      const type = ["Chính thức", "Thời vụ", "Sinh viên"].find(x => norm(x) === norm(b.type));
      const line = String(b.line || "").trim();
      if (!id || !name || !line) return fail("Mã NV, Họ tên và Line là bắt buộc", 400, origin);
      if (joinedRaw && !joined) return fail("Ngày vào không hợp lệ", 400, origin);
      if (!shift || !type) return fail("Ca hoặc Loại nhân lực không hợp lệ", 400, origin);
      const { data, error } = await admin.rpc("hr_update_employee", {
        p_id:id,p_name:name,p_joined:joined,p_shift:shift,p_type:type,
        p_vendor:String(b.vendor||"").trim(),p_line:line,p_title:String(b.title||"").trim(),
        p_manager:String(b.manager||"").trim(),p_gender:String(b.gender||"").trim(),p_work_shift:String(b.work_shift||"").trim(),p_username:user.username
      });
      if (error) throw error; return reply(data,200,origin);
    }
    if (method === "POST" && route === "/api/delta") {
      requireHrInput(user); const body = await req.json();
      const { data, error } = await admin.rpc("hr_apply_delta", { p_body: body, p_username: user.username });
      if (error) throw error; return reply(data, 200, origin);
    }
    if (method === "POST" && route === "/api/checkins/live") {
      requireHrView(user);
      const body = await req.json().catch(() => ({}));
      const requestedDate = dateValue(body.date);
      if (!requestedDate) return fail("Chọn ngày chấm công hợp lệ (YYYY-MM-DD)", 400, origin);
      const employeeIds = Array.isArray(body.employeeIds)
        ? [...new Set(body.employeeIds.map((id: unknown) => String(id ?? "").trim()).filter(Boolean))]
        : [];
      if (employeeIds.length > 5000) return fail("Danh sách nhân viên vượt giới hạn xử lý", 400, origin);
      if (!employeeIds.length) return reply({ date: requestedDate, rows: [], total: 0, checkedIn: 0, noCheckin: 0, fetched_at: new Date().toISOString() }, 200, origin);
      const requestedWorkShift = String(body.workShift || "day").toLowerCase();
      if (!["day", "night"].includes(requestedWorkShift)) return fail("Ca làm việc không hợp lệ (day/night)", 400, origin);
      const report = await fetchLiveCheckins(requestedDate, employeeIds, requestedWorkShift);
      return reply(report, 200, origin);
    }
    if (route === "/api/one-day-workers" && method === "GET") {
      requireHrView(user);
      const { data, error } = await admin.from("one_day_workers")
        .select("id,work_date,group_shift,work_shift,labor_type,vendor,quantity,created_by,updated_by,created_at,updated_at")
        .order("work_date", { ascending: false }).order("id", { ascending: false }).limit(5000);
      if (error) throw error;
      return reply({ rows: data || [] }, 200, origin);
    }
    if (route === "/api/one-day-workers" && method === "POST") {
      requireHrInput(user);
      const body = await req.json().catch(() => ({}));
      const id = body.id == null || body.id === "" ? null : Number(body.id);
      const workDate = dateValue(body.date);
      const groupShift = ["A", "C", "HC"].find((x) => x === String(body.groupShift || "").trim());
      const workShift = ["day", "night"].find((x) => x === String(body.workShift || "").trim());
      const vendor = String(body.vendor || "").trim();
      const quantity = Number(body.quantity);
      if (id !== null && (!Number.isSafeInteger(id) || id < 1)) return fail("Mã dòng không hợp lệ", 400, origin);
      if (!workDate) return fail("Chọn ngày hợp lệ", 400, origin);
      if (!groupShift) return fail("Chọn ca A, C hoặc HC", 400, origin);
      if (!workShift) return fail("Chọn Ca ngày hoặc Ca đêm", 400, origin);
      if (!vendor || vendor.length > 120) return fail("Nhập Vendor từ 1 đến 120 ký tự", 400, origin);
      if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 100000) return fail("Số lượng phải là số nguyên từ 1 đến 100000", 400, origin);
      const values = {
        work_date: workDate, group_shift: groupShift, work_shift: workShift,
        labor_type: "Thời Vụ 1 ngày", vendor, quantity,
        updated_by: user.username, updated_at: new Date().toISOString(),
      };
      if (id !== null) {
        const { data, error } = await admin.from("one_day_workers").update(values).eq("id", id)
          .select("id,work_date,group_shift,work_shift,labor_type,vendor,quantity,created_by,updated_by,created_at,updated_at").maybeSingle();
        if (error) throw error;
        if (!data) return fail("Không tìm thấy dòng cần sửa", 404, origin);
        await audit(user.username, "one_day_worker_update", workDate + " · " + groupShift + " · " + vendor + " · " + quantity);
        return reply({ row: data }, 200, origin);
      }
      const { data, error } = await admin.from("one_day_workers").insert({ ...values, created_by: user.username })
        .select("id,work_date,group_shift,work_shift,labor_type,vendor,quantity,created_by,updated_by,created_at,updated_at").single();
      if (error) throw error;
      await audit(user.username, "one_day_worker_create", workDate + " · " + groupShift + " · " + vendor + " · " + quantity);
      return reply({ row: data }, 201, origin);
    }
    const oneDayDelete = route.match(/^\/api\/one-day-workers\/([0-9]+)$/);
    if (oneDayDelete && method === "DELETE") {
      requireHrInput(user);
      const id = Number(oneDayDelete[1]);
      if (!Number.isSafeInteger(id) || id < 1) return fail("Mã dòng không hợp lệ", 400, origin);
      const { data, error } = await admin.from("one_day_workers").delete().eq("id", id)
        .select("work_date,group_shift,work_shift,vendor,quantity").maybeSingle();
      if (error) throw error;
      if (!data) return fail("Không tìm thấy dòng cần xóa", 404, origin);
      await audit(user.username, "one_day_worker_delete", data.work_date + " · " + data.group_shift + " · " + data.vendor + " · " + data.quantity);
      return reply({ ok: true }, 200, origin);
    }
    if (method === "POST" && route === "/api/checkins/paired") {
      requireHrView(user);
      const body = await req.json().catch(() => ({}));
      const start = dateValue(body.start);
      const end = dateValue(body.end);
      if (!start || !end) return fail("Chọn ngày bắt đầu và kết thúc hợp lệ (YYYY-MM-DD)", 400, origin);
      if (start > end) return fail("Ngày bắt đầu phải trước hoặc bằng ngày kết thúc", 400, origin);
      const authorization = (Deno.env.get("ERP_ATTENDANCE_AUTHORIZATION") || "").trim();
      if (!authorization) return fail("Chưa cấu hình ERP_ATTENDANCE_AUTHORIZATION cho API chấm công", 503, origin);
      const bearerToken = authorization.replace(/^(?:Authorization:\s*)?(?:Bearer\s+)+/i, "").trim();
      if (!bearerToken) return fail("ERP_ATTENDANCE_AUTHORIZATION không hợp lệ", 503, origin);
      const authHeader = `Bearer ${bearerToken}`;
      const payload = {
        ExecuteUrl: "EXECUTETABLE/STOREDNAME/SQLPARAMS",
        sql: "",
        strConnection: "",
        storedName: "HR_spGetDataCheckinCheckout",
        filterString: null,
        sqlParams: [
          { ParamName: "Start", ParamValue: start },
          { ParamName: "End", ParamValue: end },
          { ParamName: "EmpId", ParamValue: "" },
          { ParamName: "ExportExcel", ParamValue: "true" }
        ]
      };
      let erpResponse: Response;
      try {
        erpResponse = await fetch("https://api.il-sungtech.com/SqlProvider", {
          method: "POST",
          headers: { "Authorization": authHeader, "Content-Type": "application/json", "Accept": "application/json" },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(30000)
        });
      } catch {
        throw Object.assign(new Error("Không kết nối được API chấm công ERP"), { status: 502 });
      }
      if (!erpResponse.ok) {
        let errorHint = "";
        try {
          const raw = (await erpResponse.text()).slice(0, 4000);
          let parsed: any = null;
          try { parsed = JSON.parse(raw); } catch { /* ERP may return plain text or HTML */ }
          const candidates = [parsed?.message, parsed?.error, parsed?.detail, parsed?.title, parsed?.errors, raw];
          const candidate = candidates.find((value: any) => typeof value === "string" && value.trim())
            ?? candidates.find((value: any) => Array.isArray(value) && value.some((item: any) => typeof item === "string"));
          const hint = Array.isArray(candidate) ? candidate.filter((item: any) => typeof item === "string").join("; ") : String(candidate || "");
          errorHint = hint.replace(/<[^>]*>/g, " ").replace(/Bearer\s+[^\s,;]+/gi, "Bearer [đã ẩn]")
            .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[token đã ẩn]")
            .replace(/https?:\/\/[^\s"'<>]+/gi, "[URL đã ẩn]")
            .replace(/\b[A-Za-z0-9_-]{120,}\b/g, "[chuỗi dài đã ẩn]")
            .replace(/\b\d{6,}\b/g, "[mã đã ẩn]").replace(/\s+/g, " ").trim().slice(0, 240);
        } catch { /* do not expose raw upstream response */ }
        const suffix = errorHint ? ": " + errorHint : "";
        throw Object.assign(new Error("ERP trả về HTTP " + erpResponse.status + suffix), { status: 502 });
      }
      let result: any;
      try { result = await erpResponse.json(); }
      catch { throw Object.assign(new Error("ERP không trả phản hồi JSON"), { status: 502 }); }
      if (result?.success !== true) throw Object.assign(new Error("ERP không trả dữ liệu chấm công thành công"), { status: 502 });
      const fileLink = typeof result.message === "string" ? result.message.trim() : "";
      if (!fileLink) throw Object.assign(new Error("ERP chưa trả đường dẫn file Excel ghép cặp"), { status: 502 });
      let fileUrl: URL;
      try { fileUrl = new URL(fileLink, "https://api.il-sungtech.com"); }
      catch { throw Object.assign(new Error("Đường dẫn file Excel ERP không hợp lệ"), { status: 502 }); }
      if (fileUrl.protocol !== "https:" || fileUrl.hostname !== "api.il-sungtech.com" || !fileUrl.pathname.startsWith("/Upload/Temporary/")) {
        throw Object.assign(new Error("ERP trả đường dẫn file Excel ngoài phạm vi cho phép"), { status: 502 });
      }
      let excelResponse: Response;
      try { excelResponse = await fetch(fileUrl, { signal: AbortSignal.timeout(30000) }); }
      catch { throw Object.assign(new Error("Không tải được file Excel ghép cặp từ ERP"), { status: 502 }); }
      if (!excelResponse.ok) throw Object.assign(new Error("ERP không tải được file Excel (HTTP " + excelResponse.status + ")"), { status: 502 });
      const contentLength = Number(excelResponse.headers.get("content-length") || 0);
      if (contentLength > 8 * 1024 * 1024) throw Object.assign(new Error("File Excel ERP vượt giới hạn 8 MB"), { status: 502 });
      const excelBytes = new Uint8Array(await excelResponse.arrayBuffer());
      if (excelBytes.byteLength > 8 * 1024 * 1024) throw Object.assign(new Error("File Excel ERP vượt giới hạn 8 MB"), { status: 502 });
      let binary = "";
      for (let offset = 0; offset < excelBytes.length; offset += 8192) {
        binary += String.fromCharCode(...excelBytes.subarray(offset, offset + 8192));
      }
      const fileBase64 = btoa(binary);
      const reportedTotal = Number(result.totalRows ?? result.rowAffected);
      return reply({ start, end, fileBase64, reported_total: Number.isFinite(reportedTotal) && reportedTotal >= 0 ? reportedTotal : null, fetched_at: new Date().toISOString() }, 200, origin);
    }
    if (method === "DELETE" && route.startsWith("/api/employees/")) {
      requireHrDelete(user);
      const id = decodeURIComponent(route.slice("/api/employees/".length)).trim();
      if (!id || id.includes("/")) return fail("Mã nhân viên không hợp lệ", 400, origin);
      const { data, error } = await admin.rpc("hr_delete_employee", { p_id: id, p_username: user.username });
      if (error) throw error;
      return reply(data, 200, origin);
    }
    if (method === "DELETE" && route === "/api/employees") {
      requireHrDelete(user);
      const b = await req.json();
      if (String(b.confirmation || "").trim() !== "XÓA TOÀN BỘ NHÂN VIÊN") return fail('Gõ đúng “XÓA TOÀN BỘ NHÂN VIÊN” để xác nhận', 400, origin);
      const { data, error } = await admin.rpc("hr_delete_all_employees", { p_username: user.username, p_confirmation: String(b.confirmation) });
      if (error) throw error;
      return reply(data, 200, origin);
    }
    if (method === "POST" && route === "/api/system/reset-data") {
      requireRole(user, ["admin"]);
      const b = await req.json();
      if (String(b.confirmation || "").trim() !== "XÂY LẠI DỮ LIỆU") {
        return fail('Gõ đúng “XÂY LẠI DỮ LIỆU” để xác nhận', 400, origin);
      }
      const [employeeCount, leaveCount, maternityCount] = await Promise.all([
        countRows("employees"),
        countRows("leaves"),
        countRows("maternity_leaves"),
      ]);
      const { error: maternityError } = await admin.from("maternity_leaves").delete().gte("id", 0);
      if (maternityError) throw maternityError;
      const { error: leaveError } = await admin.from("leaves").delete().gte("id", 0);
      if (leaveError) throw leaveError;
      const { error: employeeError } = await admin.from("employees").delete().neq("id", "");
      if (employeeError) throw employeeError;
      const { error: importError } = await admin.from("imports").delete().gte("id", 0);
      if (importError) throw importError;
      await audit(user.username, "system_reset", `Xây lại dữ liệu: đã xóa ${employeeCount} nhân viên, ${leaveCount} lượt nghỉ và ${maternityCount} hồ sơ nghỉ sinh`);
      return reply({ ok: true, removed: { employees: employeeCount, leaves: leaveCount, maternity: maternityCount } }, 200, origin);
    }
    if (route === "/api/registration-requests" && method === "GET") {
      requireRole(user, ["admin"]);
      const { data, error } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
      if (error) throw error;
      const pending = (data.users || []).filter((x: any) => x.app_metadata?.registration_status === "pending").map((x: any) => ({ id: x.id, username: String(x.email || "").replace(/@hr\.internal$/i, ""), name: String(x.user_metadata?.full_name || ""), created_at: x.app_metadata?.registration_requested_at || x.created_at }));
      pending.sort((a: any, b: any) => String(b.created_at).localeCompare(String(a.created_at)));
      return reply(pending, 200, origin);
    }
    const reviewRegistration = route.match(/^\/api\/registration-requests\/([0-9a-f-]{36})\/(approve|reject)$/i);
    if (method === "POST" && reviewRegistration) {
      requireRole(user, ["admin"]);
      const targetId = reviewRegistration[1], action = reviewRegistration[2].toLowerCase();
      const { data: targetData, error: targetError } = await admin.auth.admin.getUserById(targetId);
      if (targetError || !targetData.user) return fail("Không tìm thấy yêu cầu đăng ký", 404, origin);
      const target = targetData.user;
      if (target.app_metadata?.registration_status !== "pending") return fail("Yêu cầu này không còn ở trạng thái chờ duyệt", 409, origin);
      const username = String(target.email || "").replace(/@hr\.internal$/i, "").toLowerCase();
      const name = String(target.user_metadata?.full_name || username);
      if (action === "reject") {
        const { error } = await admin.auth.admin.deleteUser(targetId);
        if (error) throw error;
        await audit(user.username, "registration_reject", username);
        return reply({ ok: true }, 200, origin);
      }
      if (!/^[a-z0-9_.-]{3,30}$/.test(username)) return fail("Thông tin yêu cầu không hợp lệ", 400, origin);
      const { data: duplicate, error: duplicateError } = await admin.from("hr_users").select("id").eq("username", username).maybeSingle();
      if (duplicateError) throw duplicateError;
      if (duplicate && duplicate.id !== targetId) return fail("Tên đăng nhập đã được một tài khoản khác sử dụng", 409, origin);
      const { error: metadataError } = await admin.auth.admin.updateUserById(targetId, { app_metadata: { ...(target.app_metadata || {}), registration_status: "approved" } });
      if (metadataError) throw metadataError;
      const { error: profileError } = await admin.from("hr_users").upsert({ id: targetId, username, name, role: "viewer", hr_view: true, hr_input: false, hr_full: false, sx_view: true, sx_input: false, sx_full: false });
      if (profileError) {
        await admin.auth.admin.updateUserById(targetId, { app_metadata: { ...(target.app_metadata || {}), registration_status: "pending" } });
        throw profileError;
      }
      await audit(user.username, "registration_approve", username + " (viewer)");
      return reply({ ok: true }, 200, origin);
    }
    if (route === "/api/users" && method === "GET") {
      requireRole(user, ["admin"]);
      const { data, error } = await admin.from("hr_users")
        .select("username,name,role,hr_view,hr_input,hr_full,sx_view,sx_input,sx_full")
        .order("username");
      if (error) throw error;
      return reply(data, 200, origin);
    }
    if (route === "/api/users/permissions" && method === "POST") {
      requireRole(user, ["admin"]);
      const body = await req.json();
      const username = String(body.username || "").trim();
      if (!username) return fail("Thiếu tên tài khoản", 400, origin);
      const { data: target, error: targetError } = await admin.from("hr_users")
        .select("id,role").eq("username", username).maybeSingle();
      if (targetError) throw targetError;
      if (!target) return fail("Không tìm thấy tài khoản cần phân quyền", 404, origin);
      if (target.role === "admin") return fail("Tài khoản quản trị luôn có toàn quyền", 400, origin);
      const permissions = normalizePermissions(body.permissions, target.role);
      const { error } = await admin.from("hr_users").update(permissions).eq("id", target.id);
      if (error) throw error;
      await audit(user.username, "user_permissions", username + " " + JSON.stringify(permissions));
      return reply({ ok: true, username, permissions }, 200, origin);
    }
    if (route === "/api/users" && method === "POST") {
      requireRole(user, ["admin"]); const b = await req.json(), username = String(b.username||"").trim(), name = String(b.name||"").trim() || username;
      if (!/^[A-Za-z0-9_.-]{3,30}$/.test(username) || !roleSet.has(b.role)) return fail("Tên đăng nhập hoặc vai trò không hợp lệ", 400, origin);
      const { data: ex } = await admin.from("hr_users").select("id,username,name,role").eq("username",username).maybeSingle();
      if ((!ex || b.password) && String(b.password||"").length < 8) return fail("Mật khẩu phải từ 8 ký tự trở lên", 400, origin);
      if (ex?.role === "admin" && b.role !== "admin") {
        if (username === user.username) return fail("Không thể tự hạ quyền chính mình", 400, origin);
        const { count } = await admin.from("hr_users").select("id",{count:"exact",head:true}).eq("role","admin");
        if ((count||0) <= 1) return fail("Phải còn ít nhất một tài khoản admin", 400, origin);
      }
      let uid = ex?.id;
      if (!ex) {
        const { data: created, error } = await admin.auth.admin.createUser({ email: usernameEmail(username), password: String(b.password), email_confirm: true });
        if (error) throw error; uid = created.user.id;
      } else if (b.password) {
        const { error } = await admin.auth.admin.updateUserById(uid, { password: String(b.password) }); if (error) throw error;
      }
      const permissions = normalizePermissions(b.permissions, b.role);
      const { error } = await admin.from("hr_users").upsert({ id: uid, username, name, role: b.role, ...permissions }); if (error) throw error;
      await audit(user.username,"user_save",`${username} (${b.role})${b.password ? " đổi mật khẩu" : ""}`);
      return reply({ok:true},200,origin);
    }
    const delUser = route.match(/^\/api\/users\/([^/]+)$/);
    if (method === "DELETE" && delUser) {
      requireRole(user,["admin"]); const username = decodeURIComponent(delUser[1]);
      const { data: target } = await admin.from("hr_users").select("id,role").eq("username",username).maybeSingle();
      if (!target) return fail("Không có tài khoản này",404,origin);
      if (username === user.username) return fail("Không thể xóa chính mình",400,origin);
      if (target.role === "admin") { const {count}=await admin.from("hr_users").select("id",{count:"exact",head:true}).eq("role","admin"); if ((count||0)<=1) return fail("Phải còn ít nhất một tài khoản admin",400,origin); }
      const {error}=await admin.auth.admin.deleteUser(target.id); if(error) throw error;
      await audit(user.username,"user_delete",username); return reply({ok:true},200,origin);
    }
    if (route === "/api/import/preview" && method === "POST") {
      requireHrInput(user); const result=await validateImport(await req.json());
      const slim:any={}; for(const k of ["adds","res","leaves"]) slim[k]={total:result[k].total,ok:result[k].rows.length,errors:result[k].errors,warnings:result[k].warnings,skipped:result[k].skipped};
      return reply(slim,200,origin);
    }
    if (route === "/api/import/commit" && method === "POST") {
      requireHrInput(user); const b=await req.json(), v=await validateImport(b), n=v.adds.rows.length+v.res.rows.length+v.leaves.rows.length;
      if (!n) return fail("Không có dòng hợp lệ nào để nhập. Chưa có gì được ghi.",400,origin);
      const summary={ok:{adds:v.adds.rows.length,res:v.res.rows.length,leaves:v.leaves.rows.length},errors:["adds","res","leaves"].reduce((s,k)=>s+v[k].errors.length,0),warnings:["adds","res","leaves"].reduce((s,k)=>s+v[k].warnings.length,0),errorSamples:["adds","res","leaves"].flatMap(k=>v[k].errors.map((e:any)=>({sheet:k,...e}))).slice(0,30)};
      const {data,error}=await admin.rpc("hr_commit_import",{p_adds:v.adds.rows,p_res:v.res.rows,p_leaves:v.leaves.rows,p_username:user.username,p_file:String(b.file||""),p_summary:summary});
      if(error) throw error;
      return reply({...data,done:{adds:v.adds.rows.length,res:v.res.rows.length,leaves:v.leaves.rows.length},errors:summary.errors,skipped:v.adds.skipped+v.res.skipped+v.leaves.skipped},200,origin);
    }
    if (route === "/api/imports" && method === "GET") {
      requireRole(user,["admin"]); const {data,error}=await admin.from("imports").select("*").order("id",{ascending:false}).limit(50); if(error)throw error;
      return reply((data||[]).map((x:any)=>({id:x.id,at:x.at,user:x.username,file:x.file,summary:x.summary})),200,origin);
    }
    if (route === "/api/audit" && method === "GET") {
      requireRole(user,["admin"]); const {data,error}=await admin.from("audit").select("*").order("id",{ascending:false}).limit(500); if(error)throw error;
      return reply((data||[]).map((x:any)=>({id:x.id,at:x.at,user:x.username,action:x.action,detail:x.detail})),200,origin);
    }
    if (route === "/api/checks" && method === "GET") {
      requireRole(user,["admin"]);
      const {data:emps,error}=await admin.from("employees").select("*"); if(error)throw error;
      const leaves=await fetchAllLeaves("*");
      const E=emps||[],L=leaves, active=E.filter((e:any)=>e.status==="active"), resigned=E.filter((e:any)=>e.status==="resigned"), by=(label:string,rows:any[])=>({label,count:rows.length,sample:rows.slice(0,8).map((r:any)=>`${r.id||r.emp_id} ${r.name||r.date}`)});
      const items=[by("Đang làm: chưa có Line",active.filter((e:any)=>!e.line)),by("Đang làm: chưa có tên quản lý (Leader)",active.filter((e:any)=>!e.manager)),by("Đang làm: chưa có giới tính",active.filter((e:any)=>!e.gender)),by("Đang làm: Ca không hợp lệ",active.filter((e:any)=>!["A","C","HC"].includes(e.shift))),by("Đang làm: Loại nhân lực không hợp lệ",active.filter((e:any)=>!["Chính thức","Thời vụ","Sinh viên"].includes(e.type))),by("Đang làm: Thời vụ chưa ghi Vendor",active.filter((e:any)=>e.type==="Thời vụ"&&!e.vendor)),by("Đã nghỉ việc nhưng thiếu ngày nghỉ",resigned.filter((e:any)=>!e.resign_date)),by("Ngày nghỉ trước ngày vào làm",L.filter((l:any)=>{const e=E.find((x:any)=>x.id===l.emp_id);return e?.joined&&l.date<e.joined;}))];
      return reply({at:new Date().toISOString(),counts:{active:active.length,resigned:resigned.length,leaves:L.length},items},200,origin);
    }
    return fail("Không tìm thấy API",404,origin);
  } catch (e) {
    const status = Number((e as any)?.status) || 400;
    return fail((e as any)?.message || "Lỗi máy chủ", status, origin);
  }
});