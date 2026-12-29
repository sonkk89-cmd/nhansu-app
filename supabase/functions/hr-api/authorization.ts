export const permissionColumns = ["hr_view", "hr_input", "hr_full", "sx_view", "sx_input", "sx_full"];
export const defaultPermissions = (role) => role === "admin"
  ? { hr_view: true, hr_input: true, hr_full: true, sx_view: true, sx_input: true, sx_full: true }
  : role === "editor"
    ? { hr_view: true, hr_input: true, hr_full: false, sx_view: true, sx_input: true, sx_full: false }
    : role === "production_editor"
      ? { hr_view: true, hr_input: false, hr_full: false, sx_view: true, sx_input: true, sx_full: false }
      : { hr_view: true, hr_input: false, hr_full: false, sx_view: true, sx_input: false, sx_full: false };
export const normalizePermissions = (value, role) => {
  if (role === "admin") return { hr_view: true, hr_input: true, hr_full: true, sx_view: true, sx_input: true, sx_full: true };
  const defaults = defaultPermissions(role);
  const source = value && typeof value === "object" ? value : {};
  const result = {};
  for (const key of permissionColumns) result[key] = typeof source[key] === "boolean" ? source[key] : defaults[key];
  if (result.hr_full) result.hr_view = result.hr_input = true;
  if (result.hr_input) result.hr_view = true;
  if (result.sx_full) result.sx_view = result.sx_input = true;
  if (result.sx_input) result.sx_view = true;
  return result;
};
export const canHrView = (u) => u.role === "admin" || u.hr_view === true || u.hr_full === true;
export const canHrInput = (u) => u.role === "admin" || u.hr_input === true || u.hr_full === true;
export const canHrDelete = (u) => u.role === "admin";
export const requireHrDelete = (u) => {
  if (!canHrDelete(u)) throw Object.assign(new Error("Chỉ Admin được quyền xóa dữ liệu nhân sự"), { status: 403 });
};
export const requireHrView = (u) => {
  if (!canHrView(u)) throw Object.assign(new Error("Tài khoản chưa được cấp quyền xem dữ liệu nhân sự"), { status: 403 });
};
export const requireHrInput = (u) => {
  if (!canHrInput(u)) throw Object.assign(new Error("Tài khoản chưa được cấp quyền cập nhật dữ liệu nhân sự"), { status: 403 });
};
