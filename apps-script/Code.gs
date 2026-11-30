/** App Prod - Backend (Google Apps Script) */
const SS_ID = '1ZXARvEzT-fmtyrTocqrwNsSScKCtIzUN_h-QosIKmRI';   // Google Sheet (để trống nếu script mở từ chính Sheet)
const TZ = 'Asia/Ho_Chi_Minh';
const LINE = 'Line';

function doGet() {
  return HtmlService.createHtmlOutput(
    '<main style="font:16px system-ui;max-width:640px;margin:12vh auto;padding:24px;color:#14202e">' +
    '<h2>Ứng dụng Sản xuất</h2><p>Đăng nhập qua ứng dụng Nhân sự để sử dụng mô-đun Sản xuất.</p>' +
    '<p><a href="https://sonkk89-cmd.github.io/nhansu-app/">Mở ứng dụng Nhân sự – Sản xuất</a></p></main>'
  ).setTitle('Sản xuất – đăng nhập qua Nhân sự');
}

// Endpoint này xác minh phiên đăng nhập với HR API trước mỗi thao tác.
const HR_API_VERIFY_URL = 'https://rhcnogepfjvcikhvfubx.supabase.co/functions/v1/hr-api/api/production/verify';
const PROD_READ_ACTIONS = ['getInit','getOutput','getNhanLuc','getTargets','getHandover'];
const PROD_WRITE_ACTIONS = ['saveOutput','saveTargets','saveNhanLuc','removeNhanLuc','saveHandover'];
let PROD_ACTOR = '';
function jsonOutput_(data){return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);}
function doPost(e){
 try{
  const body=JSON.parse(e&&e.postData&&e.postData.contents||'{}');
  const action=String(body.action||''),args=Array.isArray(body.args)?body.args:[],token=String(body.token||'');
  if(!token)return jsonOutput_({ok:false,status:401,error:'Thiếu phiên đăng nhập nhân sự.'});
  const authResponse=UrlFetchApp.fetch(HR_API_VERIFY_URL,{method:'post',contentType:'application/json',headers:{Authorization:'Bearer '+token},payload:'{}',muteHttpExceptions:true});
  let auth={};try{auth=JSON.parse(authResponse.getContentText()||'{}')}catch(_){}
  if(authResponse.getResponseCode()!==200||!auth.ok||!auth.me)return jsonOutput_({ok:false,status:authResponse.getResponseCode()||401,error:auth.error||'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.'});
  if(PROD_WRITE_ACTIONS.indexOf(action)>=0&&['admin','editor'].indexOf(auth.me.role)<0)return jsonOutput_({ok:false,status:403,error:'Tài khoản chỉ có quyền xem, không được sửa dữ liệu sản xuất.'});
  PROD_ACTOR = String(auth.me.name || auth.me.username || '');
  const handlers={
   getInit:()=>getInit(),getOutput:()=>getOutput.apply(null,args),saveOutput:()=>saveOutput.apply(null,args),
   getNhanLuc:()=>getNhanLuc.apply(null,args),saveNhanLuc:()=>saveNhanLuc.apply(null,args),removeNhanLuc:()=>removeNhanLuc.apply(null,args),
   getTargets:()=>getTargets.apply(null,args),saveTargets:()=>saveTargets.apply(null,args),
   getHandover:()=>getHandover.apply(null,args),saveHandover:()=>saveHandover.apply(null,args)
  };
  if(!handlers[action]||(PROD_READ_ACTIONS.indexOf(action)<0&&PROD_WRITE_ACTIONS.indexOf(action)<0))return jsonOutput_({ok:false,status:404,error:'Không tìm thấy chức năng sản xuất: '+action});
  return jsonOutput_({ok:true,result:handlers[action]()});
 }catch(err){return jsonOutput_({ok:false,status:400,error:String(err&&err.message||err)})}
}
const ss_ = () => SS_ID ? SpreadsheetApp.openById(SS_ID) : SpreadsheetApp.getActiveSpreadsheet();
const pad_ = n => ('0' + n).slice(-2);
const norm_ = s => String(s).toLowerCase().replace(/đ/g, 'd').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');

// Danh sách Line lấy từ sheet "Line" (cột A, dòng 1 là tiêu đề). Thêm Line mới = nhập thêm dòng ở sheet này.
function lines_() {
  const ss = ss_();
  let sh = ss.getSheetByName(LINE);
  if (!sh) { sh = ss.insertSheet(LINE); sh.getRange(1, 1, 3, 1).setValues([['Line'], ['Line1'], ['Line2']]); }
  const v = sh.getRange(1, 1, Math.max(sh.getLastRow(), 1), 1).getDisplayValues();
  return v.slice(1).map(r => String(r[0]).trim()).filter(x => x);
}

// Ca ngày 08:01-20:00. Ca đêm 20:01-08:00 (sáng hôm sau),
// đêm thuộc NGÀY BẮT ĐẦU ca (00:00-08:00 tính vào ca đêm của hôm trước).
function shiftInfo_(d) {
  const t = +Utilities.formatDate(d, TZ, 'H') * 60 + (+Utilities.formatDate(d, TZ, 'm'));
  const s = Math.floor(t / 30) * 30;
  const day = t >= 481 && t < 1201;  // 08:01 = 481 phút, 20:01 = 1201 phút
  const base = t < 481 ? new Date(d.getTime() - 864e5) : d;
  return { shift: day ? 'Ngày' : 'Đêm', slot: pad_(Math.floor(s / 60)) + ':' + (s % 60 ? '30' : '00'),
           date: Utilities.formatDate(base, TZ, 'yyyy-MM-dd') };
}

// Thông tin khởi tạo: ca hiện tại + danh sách Line
function getInit() {
  return { now: shiftInfo_(new Date()), lines: lines_() };
}


/* ===================== NHÂN LỰC DƯ =====================
 * Sheet "TCNL" (tiêu chuẩn nhân lực, ĐỌC TRỰC TIẾP): cột A = Model, C = OP, D = SP, E = LD (dòng tiêu đề/không có số bị bỏ qua).
 * Có thêm cột "Line" (tiêu đề đúng chữ Line): ô Line trống = mặc định của Model, có Line = tiêu chuẩn riêng của line đó.
 * Sheet "History NL": app tự tạo và ghi, mỗi dòng = 1 Line của 1 ca:
 *   Ngày ca | Ca | Line | Model | TC OP | TC SP | TC LD | TC Total | TT OP | TT SP | TT LD | TT Total | Dư/Thiếu | Ghi chú (lý do) | Người nhập | Cập nhật
 * Dư/Thiếu = Total thực tế - Total tiêu chuẩn (dương = dư, âm = thiếu). Mỗi Line chỉ có 1 dòng trong 1 ca.
 */
const TCNL = 'TCNL', NL = 'History NL';
const NL_HEAD = ['Ngày ca', 'Ca', 'Line', 'Model', 'TC OP', 'TC SP', 'TC LD', 'TC Total', 'TT OP', 'TT SP', 'TT LD', 'TT Total', 'Dư/Thiếu', 'Ghi chú', 'Người nhập', 'Cập nhật'];
const NL_N = NL_HEAD.length;

function nlSheet_(ss) {
  let sh = ss.getSheetByName(NL);
  if (!sh) {
    sh = ss.insertSheet(NL); sh.appendRow(NL_HEAD); sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, NL_N).setFontWeight('bold');
  }
  return sh;
}

// Khóa so khớp Line: bỏ dấu/khoảng trắng/chữ "Line" đứng đầu ("Line 13" = "13" = "line13")
function lineKey_(x) { return norm_(x).replace(/^line/, ''); }

// Đọc tiêu chuẩn từ TCNL.
// Cột Model (A hoặc cột có tiêu đề "Model"), OP / SP / LD (cột có tiêu đề OP, SP, LD; không có tiêu đề thì C, D, E),
// cột "Line" (tùy chọn): ô Line trống = tiêu chuẩn mặc định của Model; ô Line có giá trị (có thể nhiều line, cách nhau , ; /) = chỉ áp dụng cho line đó.
// -> { models: [...], std: { model: {op,sp,ld} } (mặc định), stdLine: { model: { lineKey: {op,sp,ld} } } }
function readTcnl_(ss) {
  const sh = ss.getSheetByName(TCNL), models = [], std = {}, stdLine = {}, first = {};
  if (!sh) throw new Error('Không thấy sheet "' + TCNL + '"');
  const n = sh.getLastRow(); if (n < 1) return { models: models, std: std, stdLine: stdLine };
  const v = sh.getRange(1, 1, n, Math.max(8, sh.getLastColumn())).getDisplayValues();
  let hr = -1, cM = 0, cL = -1, cO = 2, cS = 3, cD = 4;
  for (let r = 0; r < Math.min(6, n) && hr < 0; r++) {
    const h = v[r].map(norm_);
    if (h.indexOf('line') < 0) continue;
    hr = r; cL = h.indexOf('line');
    const f = re => h.findIndex(x => re.test(x));
    let i;
    if ((i = f(/^model$/)) >= 0) cM = i;
    if ((i = f(/^(tc)?op$/)) >= 0) cO = i;
    if ((i = f(/^(tc)?sp$/)) >= 0) cS = i;
    if ((i = f(/^(tc)?ld$/)) >= 0) cD = i;
  }
  const num = x => { const f = parseFloat(String(x).replace(',', '.')); return isNaN(f) ? null : f; };
  let last = '';
  for (let r = hr + 1; r < n; r++) {
    const row = v[r], mm = String(row[cM]).trim();
    if (mm) last = mm;
    const m = mm || last;
    const op = num(row[cO]), sp = num(row[cS]), ld = num(row[cD]);
    if (!m || (op === null && sp === null && ld === null)) continue;
    const val = { op: op || 0, sp: sp || 0, ld: ld || 0 };
    if (models.indexOf(m) < 0) models.push(m);
    if (!first[m]) first[m] = val;
    const lines = cL >= 0 ? String(row[cL]).split(/[,;\/\n]+/).map(lineKey_).filter(Boolean) : [];
    if (lines.length) { const o = stdLine[m] = stdLine[m] || {}; lines.forEach(k => { if (!o[k]) o[k] = val; }); }
    else if (!std[m]) std[m] = val;
  }
  models.forEach(m => { if (!std[m]) std[m] = first[m]; });  // model chỉ có dòng theo Line: lấy dòng đầu làm mặc định
  return { models: models, std: std, stdLine: stdLine };
}
// Tiêu chuẩn của Model theo Line (có điều kiện Line thì lấy theo Line, không thì mặc định)
function stdFor_(t, model, line) {
  const lm = t.stdLine[model], k = lineKey_(line);
  return (lm && lm[k]) || t.std[model] || { op: 0, sp: 0, ld: 0 };
}

function getNhanLuc(date, shift) {
  const ss = ss_(), now = shiftInfo_(new Date()), tz = ss.getSpreadsheetTimeZone();
  date = date || now.date; shift = ca_(shift || now.shift);
  const t = readTcnl_(ss), sh = nlSheet_(ss), n = sh.getLastRow(), nb = x => x === '' ? '' : (Number(x) || 0);
  const recs = n < 2 ? [] : sh.getRange(2, 1, n - 1, NL_N).getValues()
    .filter(r => dateKey_(r[0], tz) === date && ca_(r[1]) === shift && String(r[2]).trim())
    .map(r => ({ line: String(r[2]).trim(), model: String(r[3]).trim(), op: nb(r[8]), sp: nb(r[9]), ld: nb(r[10]), note: String(r[13] || '') }));
  return { date: date, shift: shift, lines: lines_(), models: t.models, std: t.std, stdLine: t.stdLine, recs: recs };
}

// Lưu các Line đã nhập (cập nhật nếu Line đó đã có trong ca, chưa có thì thêm mới)
function saveNhanLuc(date, shift, items) {
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const ss = ss_(), tz = ss.getSpreadsheetTimeZone(), t = readTcnl_(ss), sh = nlSheet_(ss);
    shift = ca_(shift);
    const n = sh.getLastRow(), rows = n < 2 ? [] : sh.getRange(2, 1, n - 1, 3).getValues(), idx = {};
    rows.forEach((r, i) => { if (dateKey_(r[0], tz) === date && ca_(r[1]) === shift) idx[String(r[2]).trim()] = i + 2; });
    let by = PROD_ACTOR; if (!by) try { by = Session.getActiveUser().getEmail(); } catch (e) {}
    const ts = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss');
    const nb = x => (x === '' || x == null) ? '' : (Number(x) || 0), z = x => x === '' ? 0 : x;
    const seen = {};
    items.forEach(it => {
      const line = String(it.line || '').trim(), model = String(it.model || '').trim();
      if (!line || !model) throw new Error('Thiếu Line hoặc Model');
      if (seen[line]) throw new Error('Line "' + line + '" bị trùng trong ca này');
      seen[line] = 1;
      const s = stdFor_(t, model, line);
      const op = nb(it.op), sp = nb(it.sp), ld = nb(it.ld);
      const tc = s.op + s.sp + s.ld, tt = z(op) + z(sp) + z(ld);
      const row = [date, shift, line, model, s.op, s.sp, s.ld, tc, op, sp, ld, tt, tt - tc, String(it.note || ''), by, ts];
      const r = idx[line] || sh.getLastRow() + 1;
      sh.getRange(r, 1, 1, 1).setNumberFormat('@');
      sh.getRange(r, 1, 1, NL_N).setValues([row]);
      idx[line] = r;
    });
    return true;
  } finally { lock.releaseLock(); }
}

function removeNhanLuc(date, shift, line) {
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const ss = ss_(), tz = ss.getSpreadsheetTimeZone(), sh = nlSheet_(ss), n = sh.getLastRow();
    shift = ca_(shift);
    if (n < 2) return true;
    const v = sh.getRange(2, 1, n - 1, 3).getValues();
    for (let i = v.length - 1; i >= 0; i--) {
      if (dateKey_(v[i][0], tz) === date && ca_(v[i][1]) === shift && String(v[i][2]).trim() === String(line).trim()) sh.deleteRow(i + 2);
    }
    return true;
  } finally { lock.releaseLock(); }
}


/* ===================== BÁO CÁO SẢN LƯỢNG =====================
 * Sheet "baocaosanluong" (bạn tự nhập Ngày, Ca, Line, Leader, Model, Mục tiêu):
 *   A Ngày | B Ca | C Line | D Leader | E Model | F Mục tiêu | G Sản Lượng | H Tỉ lệ | I Nguyên nhân | J Người nhập | K Cập nhật
 * App đọc A:F theo Ngày + Ca, ghi G:I (sản lượng, tỉ lệ tự tính, nguyên nhân) + J:K đúng dòng của Line/Model đó.
 * Cột Ca nhập tay: "Ngày" hoặc "Đêm" (để trống = Ca ngày). Ca đêm tính theo NGÀY BẮT ĐẦU ca (20:01).
 */
const BC = 'baocaosanluong';

function bc_() {
  const ss = ss_(), sh = ss.getSheetByName(BC);
  if (!sh) throw new Error('Không thấy sheet "' + BC + '"');
  return { sh: sh, tz: ss.getSpreadsheetTimeZone() };
}

function dateKey_(v, tz) {
  if (v instanceof Date) return Utilities.formatDate(v, tz, 'yyyy-MM-dd');
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return m[1] + '-' + pad_(m[2]) + '-' + pad_(m[3]);
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  return m ? m[3] + '-' + pad_(m[2]) + '-' + pad_(m[1]) : '';
}

// Ca nhập tay: chứa "đêm/dem" -> Đêm, còn lại (kể cả để trống) -> Ngày
const ca_ = v => norm_(v).indexOf('dem') >= 0 ? 'Đêm' : 'Ngày';

// Đọc số: "1,505" / "1.505" / 1.505 (Sheets hiểu nhầm dấu chấm nghìn) -> 1505. Rỗng/"-" -> ''
function num_(v) {
  if (v === '' || v == null) return '';
  let n;
  if (typeof v === 'number') n = v;
  else {
    const s = String(v).trim().replace(/\s/g, '');
    if (!/\d/.test(s)) return '';
    n = parseFloat(s.replace(/[.,](?=\d{3}(\D|$))/g, '').replace(',', '.'));
  }
  if (isNaN(n)) return '';
  return Number.isInteger(n) ? n : Math.round(n * 1000);
}

const isTotal_ = r => /^total$/i.test(String(r[2]).trim());
const inCa_ = (r, tz, date, shift) => dateKey_(r[0], tz) === date && ca_(r[1]) === shift;

function getOutput(date, shift) {
  const b = bc_(), n = b.sh.getLastRow();
  if (n < 2) return [];
  return b.sh.getRange(2, 1, n - 1, 9).getValues()
    .filter(r => inCa_(r, b.tz, date, shift) && String(r[2]).trim() && !isTotal_(r))
    .map(r => ({ line: String(r[2]).trim(), leader: String(r[3]).trim(), model: String(r[4]).trim(),
                 target: num_(r[5]) || 0, qty: num_(r[6]), reason: r[8] ? String(r[8]) : '' }));
}

// Chỉ nhận các dòng đã chỉnh (dirty) để nhiều Leader nhập cùng lúc không ghi đè nhau
function saveOutput(date, shift, items) {
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const b = bc_(), sh = b.sh, n = sh.getLastRow();
    if (n < 2) throw new Error('Sheet chưa có dữ liệu');
    const rows = sh.getRange(2, 1, n - 1, 9).getValues(), idx = {};
    let totalRow = 0;
    rows.forEach((r, i) => {
      if (!inCa_(r, b.tz, date, shift)) return;
      if (isTotal_(r)) totalRow = i + 2;
      else if (String(r[2]).trim()) idx[String(r[2]).trim() + '|' + String(r[4]).trim()] = i;
    });
    let by = PROD_ACTOR; if (!by) try { by = Session.getActiveUser().getEmail(); } catch (e) {}
    const ts = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss');
    if (!sh.getRange(1, 10).getValue()) sh.getRange(1, 10, 1, 2).setValues([['Người nhập', 'Cập nhật']]);
    items.forEach(it => {
      const i = idx[String(it.line).trim() + '|' + String(it.model).trim()];
      if (i === undefined) return;
      const q = (it.qty === '' || it.qty == null) ? '' : Number(it.qty), t = num_(rows[i][5]);
      sh.getRange(i + 2, 7, 1, 3).setValues([[q, (q === '' || !t) ? '' : q / t, it.reason || '']]);
      sh.getRange(i + 2, 8).setNumberFormat('0%');
      sh.getRange(i + 2, 10, 1, 2).setValues([[by, ts]]);
      rows[i][6] = q;
    });
    if (totalRow) { // cập nhật dòng Total của đúng ngày + ca
      let tq = 0, tt = 0;
      Object.keys(idx).forEach(k => { tq += Number(rows[idx[k]][6]) || 0; tt += num_(rows[idx[k]][5]) || 0; });
      sh.getRange(totalRow, 7, 1, 2).setValues([[tq || '-', tt ? tq / tt : 0]]);
      sh.getRange(totalRow, 8).setNumberFormat('0%');
    }
    return true;
  } finally { lock.releaseLock(); }
}


/* ===================== NHẬP MỤC TIÊU HẰNG NGÀY =====================
 * Ghi thẳng vào sheet "baocaosanluong" (cột A Ngày | B Ca | C Line | D Leader | E Model | F Mục tiêu).
 * Dòng đã có thì cập nhật tại chỗ (giữ nguyên Sản lượng/Nguyên nhân G:K), dòng mới chèn vào cuối khối của ngày + ca đó
 * (trước dòng Total nếu có), dòng bị xóa trên app thì xóa khỏi sheet khi Lưu.
 */
function getTargets(date, shift) {
  const ss = ss_(), b = bc_(), now = shiftInfo_(new Date()), n = b.sh.getLastRow();
  date = date || now.date; shift = ca_(shift || now.shift);
  const rows = n < 2 ? [] : b.sh.getRange(2, 1, n - 1, 6).getValues();
  const lines = [], leaders = [], lineLeader = {}, models = [];
  const addU = (a, v) => { v = String(v || '').trim(); if (v && a.indexOf(v) < 0) a.push(v); };
  try { const ls = ss.getSheetByName(LINE);
    if (ls && ls.getLastRow() > 1) ls.getRange(2, 1, ls.getLastRow() - 1, Math.min(2, ls.getMaxColumns())).getDisplayValues().forEach(r => {
      const l = String(r[0]).trim(), d = String(r[1] || '').trim();
      if (l) { addU(lines, l); if (d) lineLeader[l] = d; }
      addU(leaders, d);
    });
  } catch (e) {}
  rows.forEach(r => { if (isTotal_(r)) return; addU(models, r[4]); addU(leaders, r[3]); });
  try { Object.keys(readCodes_(ss).codes).forEach(m => { if (m !== '*') addU(models, m); }); } catch (e) {}
  try { readTcnl_(ss).models.forEach(m => addU(models, m)); } catch (e) {}
  const out = rows.filter(r => inCa_(r, b.tz, date, shift) && String(r[2]).trim() && !isTotal_(r))
    .map(r => ({ line: String(r[2]).trim(), leader: String(r[3]).trim(), model: String(r[4]).trim(), target: num_(r[5]) || 0 }));
  return { date: date, shift: shift, rows: out, lines: lines, leaders: leaders, lineLeader: lineLeader, models: models };
}

function saveTargets(date, shift, items, removed) {
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const b = bc_(), sh = b.sh; shift = ca_(shift);
    if (!dateKey_(date, b.tz)) throw new Error('Ngày không hợp lệ');
    const key = (l, m) => String(l).trim() + '|' + String(m).trim();
    const seen = {};
    (items || []).forEach(it => {
      if (!String(it.line).trim() || !String(it.model).trim()) throw new Error('Thiếu Line hoặc Model');
      const k = key(it.line, it.model); if (seen[k]) throw new Error('Trùng Line + Model: ' + k.replace('|', ' / ')); seen[k] = 1;
    });
    // 1) chỉ mục các dòng hiện có của ngày + ca
    const scan = () => {
      const n = sh.getLastRow(), v = n < 2 ? [] : sh.getRange(2, 1, n - 1, 6).getValues(), g = { idx: {}, rows: [], total: 0, sample: v.length ? v[0][0] : null };
      v.forEach((r, i) => {
        if (!inCa_(r, b.tz, date, shift)) return;
        if (isTotal_(r)) g.total = i + 2;
        else if (String(r[2]).trim()) { g.idx[key(r[2], r[4])] = i + 2; g.rows.push(i + 2); }
      });
      return g;
    };
    let g = scan();
    const hasF = (r, c) => !!sh.getRange(r, c).getFormula();
    // 2) cập nhật dòng đã có
    const fresh = [];
    (items || []).forEach(it => {
      const r = g.idx[key(it.ol || '', it.om || '')] || g.idx[key(it.line, it.model)];
      const t = Math.max(0, Number(it.target) || 0);
      if (!r) { fresh.push(it); return; }
      sh.getRange(r, 3, 1, 4).setValues([[String(it.line).trim(), String(it.leader || '').trim(), String(it.model).trim(), t]]);
      const q = sh.getRange(r, 7).getValue();
      if (!hasF(r, 8) && q !== '' && typeof q === 'number') { sh.getRange(r, 8).setValue(t ? q / t : ''); sh.getRange(r, 8).setNumberFormat('0%'); }
    });
    // 3) xóa dòng bị bỏ (từ dưới lên)
    const del = [];
    (removed || []).forEach(x => { const r = g.idx[key(x.line, x.model)]; if (r && del.indexOf(r) < 0) del.push(r); });
    del.sort((a, c) => c - a).forEach(r => sh.deleteRow(r));
    // 4) thêm dòng mới vào cuối khối (trước Total)
    if (fresh.length) {
      g = scan();
      const lastData = g.rows.length ? Math.max.apply(null, g.rows) : 0;
      let start;
      if (g.total) { sh.insertRowsBefore(g.total, fresh.length); start = g.total; }
      else start = sh.getLastRow() + 1;
      if (lastData) sh.getRange(lastData, 1, 1, 11).copyTo(sh.getRange(start, 1, fresh.length, 11), SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
      const sm = g.sample, dstr = Utilities.formatDate(Utilities.parseDate(date, b.tz, 'yyyy-MM-dd'), b.tz, 'dd/MM/yyyy');
      const aVal = sm instanceof Date || sm === null ? Utilities.parseDate(date, b.tz, 'yyyy-MM-dd') : (/^\d{4}-/.test(String(sm).trim()) ? date : dstr);
      const vals = fresh.map(it => [aVal, shift, String(it.line).trim(), String(it.leader || '').trim(), String(it.model).trim(), Math.max(0, Number(it.target) || 0)]);
      if (aVal instanceof Date) sh.getRange(start, 1, fresh.length, 1).setNumberFormat('dd/mm/yyyy');
      sh.getRange(start, 1, fresh.length, 6).setValues(vals);
    }
    // 5) dòng Total của ngày + ca: cập nhật tổng mục tiêu
    g = scan();
    if (g.total && g.rows.length) {
      const first = Math.min.apply(null, g.rows), last = Math.max.apply(null, g.rows);
      if (hasF(g.total, 6)) sh.getRange(g.total, 6).setFormula('=SUM(F' + first + ':F' + last + ')');
      else { let tt = 0; g.rows.forEach(r => { tt += num_(sh.getRange(r, 6).getValue()) || 0; }); sh.getRange(g.total, 6).setValue(tt); }
    }
    return true;
  } finally { lock.releaseLock(); }
}


/* ===================== GIAO CA - KIỂM KÊ VẬT LIỆU =====================
 * Sheet "lichsugiaoca": app tự ghi, mỗi dòng = 1 Line x 1 Model x 1 code vật liệu của 1 ca
 *   Ngày ca | Ca | Line | Leader | Model | Rear đầu chuyền | Kho nợ | Cần | Code vật liệu | Đếm kho nợ | Đếm thực tế | GAP | Người nhập | Cập nhật
 * Sheet "GiaoCa_Code": danh mục kiểm kê, ĐỌC TRỰC TIẾP mỗi lần mở/tải (sửa sheet là app đổi theo).
 *   Danh sách Model và code của từng Model lấy ở đây. Cột: Model | Code vật liệu | Hệ số x (trống = 1).
 *   Model "*" (hoặc "Chung") = code dùng chung cho model chưa khai báo riêng. Ô Model trống = lấy Model dòng trên.
 *   Kiểu ngang (dòng 1 = tên model, bên dưới là code, hệ số = 1) cũng được nhận.
 * Cần (tổng) = Rear đầu chuyền + Kho nợ  |  Cần của từng code = (Cần + Dải chuyền của code) x Hệ số  |  GAP (mỗi code) = (Kho nợ + Thực tế) - ((Cần + Dải chuyền) x Hệ số)
 */
const HC = 'lichsugiaoca', HM = 'GiaoCa_Code', HM_GID = 419207460;  // sheet danh mục: tìm theo gid trước, không thấy thì theo tên
const HC_HEAD = ['Ngày ca', 'Ca', 'Line', 'Leader', 'Model', 'Rear đầu chuyền', 'Kho nợ', 'Cần', 'Code vật liệu', 'Đếm kho nợ', 'Đếm thực tế', 'GAP', 'Người nhập', 'Cập nhật', 'Dải chuyền'];
const HC_N = HC_HEAD.length;
const DEFAULT_CODES = ['Mạch FPCB', 'BRK Mạch', 'Mic', 'Airvent'];

// Tìm sheet danh mục: theo gid trước, rồi theo tên (không phân biệt hoa/thường, dấu)
function catalogSheet_(ss) {
  return ss.getSheets().filter(x => x.getSheetId() === HM_GID)[0] || ss.getSheetByName(HM)
    || ss.getSheets().filter(x => norm_(x.getName()) === norm_(HM))[0] || null;
}

// Đọc danh mục -> { codes: {model: [code,...]}, coef: {model: {code: hệ số}} } (đọc mới mỗi lần gọi)
function readCodes_(ss) {
  const sh = catalogSheet_(ss), codes = {}, coef = {};
  if (!sh || sh.getLastRow() < 1) return { codes: codes, coef: coef };
  const v = sh.getDataRange().getDisplayValues();
  const h = v[0].map(norm_);
  const star = m => /^(\*|chung|all|tatca|default|macdinh)$/.test(norm_(m)) ? '*' : String(m).trim();
  const kNum = x => { const n = parseFloat(String(x).replace(/[x×*\s]/gi, '').replace(',', '.')); return n > 0 ? n : 1; };
  const add = (m, c, k) => {
    m = star(m); c = String(c).trim(); if (!m || !c) return;
    const a = codes[m] = codes[m] || [];
    if (a.indexOf(c) < 0) a.push(c);
    (coef[m] = coef[m] || {})[c] = k;
  };
  const cm = h.findIndex(x => x.includes('model'));
  if (cm >= 0) { // kiểu dọc
    let ck = h.findIndex((x, i) => i !== cm && /heso|^hs$|^x$|coef|dinhmuc|ratio|nhan|multipl/.test(x));
    let cc = h.findIndex((x, i) => i !== cm && i !== ck && /code|vatlieu|vattu|material|noidung|hangmuc|ten/.test(x));
    if (cc < 0) cc = h.findIndex((x, i) => i !== cm && i !== ck && x);
    if (cc < 0) cc = cm + 1;
    let last = '';
    for (let r = 1; r < v.length; r++) {
      const m = String(v[r][cm]).trim() || last; last = m;
      add(m, v[r][cc], ck >= 0 ? kNum(v[r][ck]) : 1);
    }
  } else { // kiểu ngang: tiêu đề cột = tên model
    for (let c = 0; c < h.length; c++) {
      const m = String(v[0][c]).trim(); if (!m) continue;
      for (let r = 1; r < v.length; r++) add(m, v[r][c], 1);
    }
  }
  return { codes: codes, coef: coef };
}
// Model có code riêng thì dùng của nó, không thì dùng "*"
function kOf_(cat, model, code) {
  const own = cat.codes[model] && cat.codes[model].length ? model : '*';
  return (cat.coef[own] && cat.coef[own][code]) || 1;
}

function hand_() {
  const ss = ss_();
  let h = ss.getSheetByName(HC) || ss.insertSheet(HC);
  // tab trống (hoặc chưa có dữ liệu) -> ghi tiêu đề đúng cấu trúc
  if (h.getLastRow() <= 1 && String(h.getRange(1, 10).getValue()).trim() !== HC_HEAD[9]) {
    h.getRange('A:E').setNumberFormat('@'); h.getRange('I:I').setNumberFormat('@');
    h.getRange(1, 1, 1, HC_N).setValues([HC_HEAD]).setFontWeight('bold'); h.setFrozenRows(1);
  }
  // sheet cũ (14 cột) -> thêm cột 15 "Dải chuyền"
  if (h.getMaxColumns() < HC_N) h.insertColumnsAfter(h.getMaxColumns(), HC_N - h.getMaxColumns());
  if (!String(h.getRange(1, HC_N).getValue()).trim()) h.getRange(1, HC_N).setValue(HC_HEAD[HC_N - 1]).setFontWeight('bold');
  return { h: h, tz: ss.getSpreadsheetTimeZone() };
}

function getHandover(date, shift) {
  const s = hand_(), now = shiftInfo_(new Date()), ss = ss_();
  date = date || now.date; shift = ca_(shift || now.shift);
  const lines = [], leaders = [], lineLeader = {}, models = [];
  const ls = ss.getSheetByName(LINE);
  try { if (ls && ls.getLastRow() > 1) {
    ls.getRange(2, 1, ls.getLastRow() - 1, Math.min(2, ls.getMaxColumns())).getDisplayValues().forEach(r => {
      const l = String(r[0]).trim(), d = String(r[1] || '').trim();
      if (l) { lines.push(l); if (d) lineLeader[l] = d; }
      if (d && leaders.indexOf(d) < 0) leaders.push(d);
    });
  } } catch (e) {}
  const bc = ss.getSheetByName(BC);
  try { if (bc && bc.getLastRow() > 1) {
    bc.getRange(2, 1, bc.getLastRow() - 1, 5).getDisplayValues().forEach(r => {
      if (/^total$/i.test(String(r[2]).trim())) return;
      const m = String(r[4]).trim(), d = String(r[3]).trim();
      if (m && models.indexOf(m) < 0) models.push(m);
      if (d && leaders.indexOf(d) < 0) leaders.push(d);
    });
  } } catch (e) {}
  const cat = readCodes_(ss), codes = cat.codes;
  const catModels = Object.keys(codes).filter(m => m !== '*');
  if (catModels.length) { models.length = 0; catModels.forEach(m => models.push(m)); }  // danh sách Model lấy từ GiaoCa_Code
  if (!codes['*']) codes['*'] = DEFAULT_CODES.slice();
  const n = s.h.getLastRow(), n0 = v => { const x = Number(v); return isNaN(x) ? 0 : x; }, nb = v => v === '' ? '' : n0(v);
  const recs = n < 2 ? [] : s.h.getRange(2, 1, n - 1, HC_N).getValues()
    .filter(r => dateKey_(r[0], s.tz) === date && ca_(r[1]) === shift && String(r[2]).trim())
    .map(r => ({ line: String(r[2]).trim(), leader: String(r[3]).trim(), model: String(r[4]).trim(),
                 rear: n0(r[5]), debt: n0(r[6]), need: n0(r[7]), code: String(r[8]).trim(), dq: nb(r[9]), qty: nb(r[10]), dc: nb(r[14]) }));
  return { meta: { lines: lines, leaders: leaders, lineLeader: lineLeader, models: models, codes: codes, coef: cat.coef, now: now }, recs: recs, date: date, shift: shift };
}

// Ghi / cập nhật kiểm kê của 1 Line + Model trong 1 ca (ghi đè dòng cũ nếu đã nhập)
function saveHandover(p) {
  if (!p.line || !p.model || !p.leader) throw new Error('Chọn đủ Line, Leader, Model');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const s = hand_(), sh = s.h, shift = ca_(p.shift), date = dateKey_(p.date, s.tz);
    if (!date) throw new Error('Ngày không hợp lệ');
    const rear = Math.max(0, Number(p.rear) || 0), debt = Math.max(0, Number(p.debt) || 0), need = rear + debt;
    let by = PROD_ACTOR; if (!by) try { by = Session.getActiveUser().getEmail(); } catch (e) {}
    const ts = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss');
    const n = sh.getLastRow(), rows = n < 2 ? [] : sh.getRange(2, 1, n - 1, HC_N).getValues(), idx = {};
    rows.forEach((r, i) => {
      if (dateKey_(r[0], s.tz) === date && ca_(r[1]) === shift && String(r[2]).trim() === p.line && String(r[4]).trim() === p.model)
        idx[String(r[8]).trim()] = i + 2;
    });
    const add = [], num = v => (v === '' || v == null) ? '' : Number(v), cat = readCodes_(ss_()), rd = x => Math.round(x * 1000) / 1000;
    (p.items || []).forEach(it => {
      const code = String(it.code).trim(); if (!code) return;
      const dq = num(it.dq), q = num(it.qty);
      const dc = num(it.dc);  // Dải chuyền (rear dải chuyền) của code
      const nk = rd((need + (dc === '' ? 0 : dc)) * kOf_(cat, p.model, code));  // Cần của code = (Rear + Kho nợ + Dải chuyền) x Hệ số
      const row = [date, shift, p.line, p.leader, p.model, rear, debt, nk, code, dq, q, rd((dq === '' ? 0 : dq) + (q === '' ? 0 : q) - nk), by, ts, dc];
      if (idx[code]) { sh.getRange(idx[code], 1, 1, 5).setNumberFormat('@'); sh.getRange(idx[code], 1, 1, HC_N).setValues([row]); }
      else add.push(row);
    });
    if (add.length) {
      const r0 = sh.getLastRow() + 1;
      sh.getRange(r0, 1, add.length, 5).setNumberFormat('@'); sh.getRange(r0, 9, add.length, 1).setNumberFormat('@');
      sh.getRange(r0, 1, add.length, HC_N).setValues(add);
    }
  } finally { lock.releaseLock(); }
  return getHandover(p.date, p.shift);
}