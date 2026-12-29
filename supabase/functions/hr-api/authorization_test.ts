import { canHrDelete, canHrInput, canHrView, normalizePermissions, requireHrDelete, requireHrInput, requireHrView } from "./authorization.ts";
const assert = (condition, message) => { if (!condition) throw new Error(message); };
Deno.test("Admin retains full access even when stored flags are false", () => {
  const admin = { role: "admin", ...normalizePermissions({ hr_view: false, hr_input: false, hr_full: false, sx_view: false, sx_input: false, sx_full: false }, "admin") };
  assert(canHrView(admin), "Admin should view HR data");
  assert(canHrInput(admin), "Admin should edit HR data");
  assert(admin.hr_full && admin.sx_full, "Admin permissions should normalize to full in both areas");
  assert(canHrDelete(admin), "Admin should be allowed to delete HR data");
  requireHrView(admin); requireHrInput(admin); requireHrDelete(admin);
});
Deno.test("Editor permissions are enforced at the API boundary", () => {
  const editor = { role: "editor", ...normalizePermissions({ hr_view: true, hr_input: true }, "editor") };
  assert(canHrView(editor), "Editor should view when granted");
  assert(canHrInput(editor), "Editor should edit when granted");
  const readOnly = { role: "editor", ...normalizePermissions({ hr_view: true, hr_input: false }, "editor") };
  assert(canHrView(readOnly), "Read-only editor should view");
  assert(!canHrInput(readOnly), "Read-only editor must not edit");
  assert(!canHrDelete(readOnly), "Editor must not have Admin delete permission");
  let denied = false; try { requireHrInput(readOnly); } catch (error) { denied = error.status === 403; }
  assert(denied, "Write guard should return 403");
});
Deno.test("Viewer is denied writes and can be denied HR reads", () => {
  const viewer = { role: "viewer", ...normalizePermissions({}, "viewer") };
  assert(canHrView(viewer), "Default viewer should view HR data");
  assert(!canHrInput(viewer), "Default viewer must not edit");
  assert(!canHrDelete(viewer), "Viewer must not have Admin delete permission");
  const deniedViewer = { role: "viewer", ...normalizePermissions({ hr_view: false, hr_input: false }, "viewer") };
  assert(!canHrView(deniedViewer), "Viewer with HR view revoked must be denied");
  let denied = false; try { requireHrView(deniedViewer); } catch (error) { denied = error.status === 403; }
  assert(denied, "Read guard should return 403");
});
Deno.test("Input and full permissions always imply view", () => {
  const input = normalizePermissions({ hr_input: true }, "viewer");
  assert(input.hr_view, "HR input must imply HR view");
  const full = normalizePermissions({ hr_full: true }, "viewer");
  assert(full.hr_view && full.hr_input, "HR full must imply HR view and input");
  const sx = normalizePermissions({ sx_input: true }, "viewer");
  assert(sx.sx_view, "Production input must imply production view");
});
