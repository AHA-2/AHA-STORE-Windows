const { app, BrowserWindow, ipcMain, shell, clipboard, dialog } = require('electron');
const path = require('path');
const { execFile } = require('child_process');

const STORE_URL = 'https://ahastore.pages.dev/';

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 980,
    minHeight: 640,
    backgroundColor: '#0a1128',
    title: 'AHA STORE - متجر الحمداني',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true
    }
  });
  win.loadFile(path.join(__dirname, 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
}


// ===== صلاحيات المشرف =====
// التطبيق يجب أن يعمل كأدمن افتراضياً: بدونها لا تظهر المنافذ ولا تتم المشاركة.
// المانيفست في package.json (requestedExecutionLevel: requireAdministrator)
// يطلب الصلاحية عند تشغيل النسخة المبنية، وهذا الفحص طبقة ثانية لنسخ التطوير
// ولعرض حالة الصلاحية داخل قسم USB.
async function isAdmin() {
  if (process.platform !== 'win32') return false;
  // net session تنجح فقط بصلاحيات مشرف
  const r = await run('net', ['session'], 8000);
  return r.ok;
}

async function ensureAdmin() {
  if (process.platform !== 'win32') return true;
  if (await isAdmin()) return true;
  if (process.env.AHA_ELEVATION_ATTEMPTED) {
    await dialog.showMessageBox({
      type: 'warning',
      title: 'AHA STORE - صلاحيات المشرف',
      message: 'التطبيق يحتاج صلاحيات المشرف ليعمل بصورة صحيحة.',
      detail: 'بدون صلاحيات المشرف لن تظهر منافذ USB ولن تتم مشاركتها. أغلق التطبيق ثم شغّله بالزر الأيمن واختر «تشغيل كمسؤول»، ووافق على طلب الصلاحية.'
    });
    return true; // نكمل الفتح مع تنبيه واضح بدل الإغلاق الصامت
  }
  // محاولة إعادة التشغيل بصلاحيات مشرف عبر UAC
  const exe = process.execPath;
  const args = app.isPackaged ? [] : [app.getAppPath()];
  const argList = args.length ? ` -ArgumentList '${args.join("','")}'` : '';
  const ps = `Start-Process -FilePath '${exe.replace(/'/g, "''")}'${argList} -Verb RunAs`;
  const r = await run('powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], 60000);
  if (r.ok) { app.quit(); return false; }
  await dialog.showMessageBox({
    type: 'warning',
    title: 'AHA STORE - صلاحيات المشرف',
    message: 'تم رفض طلب صلاحيات المشرف أو تعذر طلبه.',
    detail: 'بدون صلاحيات المشرف لن تظهر منافذ USB ولن تتم مشاركتها. شغّل التطبيق بالزر الأيمن واختر «تشغيل كمسؤول»، ووافق على طلب الصلاحية حتى تعمل أقسام USB وFastboot بصورة صحيحة.'
  });
  process.env.AHA_ELEVATION_ATTEMPTED = '1';
  return true;
}

ipcMain.handle('app:adminStatus', async () => {
  const admin = await isAdmin();
  return {
    admin,
    message: admin
      ? 'التطبيق يعمل بصلاحيات المشرف، المنافذ والمشاركة متاحة.'
      : 'التطبيق لا يعمل بصلاحيات المشرف: قد لا تظهر المنافذ ولا تتم المشاركة. أعد تشغيله كمسؤول ووافق على طلب الصلاحية.'
  };
});

app.whenReady().then(async () => { if (await ensureAdmin()) createWindow(); });
app.on('window-all-closed', () => app.quit());

// تشغيل أمر خارجي وإرجاع نتيجته دون رمي استثناء للواجهة
function run(cmd, args, timeout = 30000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        code: err && typeof err.code === 'number' ? err.code : 0,
        stdout: (stdout || '').trim(),
        stderr: (stderr || '').trim(),
        error: err ? err.message : ''
      });
    });
  });
}

const USBIPD = 'usbipd';
const FASTBOOT = 'fastboot';


// ===== تصنيف أجهزة USB بأسماء واضحة =====
// التصنيف يعتمد على اسم الجهاز كما يظهر من usbipd list وعلى VID:PID،
// ويعرض الاسم الأصلي دائماً بجانب التصنيف حتى لا يضيع أي جهاز غير معروف.
const VID_NAMES = {
  '0e8d': 'MediaTek', '05c6': 'Qualcomm', '04e8': 'Samsung',
  '1782': 'Spreadtrum/UNISOC', '12d1': 'Huawei/Honor', '2717': 'Xiaomi',
  '18d1': 'Google/Android', '0bb4': 'HTC', '1004': 'LG', '0fce': 'Sony',
  '22b8': 'Motorola', '19d2': 'ZTE', '2a70': 'OnePlus', '18d1': 'Google/Android'
};

function classifyDevice(name, vidPid) {
  const n = String(name || '');
  const low = n.toLowerCase();
  const [vid, pid] = String(vidPid || '').toLowerCase().split(':');
  const com = (n.match(/\(COM(\d+)\)/i) || [])[1];
  const comLabel = com ? ' COM' + com : '';
  // معرّفات حاسمة تتقدم على الاسم العام (مثل MTK USB Port وهو BROM فعلياً)
  if (vid === '0e8d' && pid === '0003') return { label: 'منفذ MTK BootROM (BROM)' + comLabel, kind: 'brom', com: com ? 'COM' + com : '' };
  if (vid === '0e8d' && pid === '2000') return { label: 'منفذ MTK Preloader' + comLabel, kind: 'preloader', com: com ? 'COM' + com : '' };
  if (vid === '05c6' && pid === '9008') return { label: 'Qualcomm EDL 9008' + comLabel, kind: 'edl', com: com ? 'COM' + com : '' };
  const rules = [
    [/preloader/, 'منفذ MTK Preloader' + comLabel, 'preloader'],
    [/bootrom|\bbrom\b/, 'منفذ MTK BootROM (BROM)' + comLabel, 'brom'],
    [/qdloader|9008|edl/, 'Qualcomm EDL 9008' + comLabel, 'edl'],
    [/fastboot|bootloader interface|android bootloader/, 'Fastboot', 'fastboot'],
    [/adb|android debug|composite adb/, 'ADB', 'adb'],
    [/odin|samsung.*download|download mode/, 'Samsung Download/Odin' + comLabel, 'samsung'],
    [/spreadtrum|unisoc|sprd/, 'Spreadtrum/UNISOC' + comLabel, 'spreadtrum'],
    [/mediatek|\bmtk\b|vcom/, 'منفذ MTK' + comLabel, 'mtk'],
    [/qualcomm|hs-usb/, 'Qualcomm' + comLabel, 'qualcomm'],
    [/huawei|honor|hisuite|kirin/, 'Huawei/Honor' + comLabel, 'honor'],
    [/xiaomi|redmi|poco/, 'Xiaomi' + comLabel, 'xiaomi'],
    [/samsung/, 'Samsung' + comLabel, 'samsung'],
    [/usb serial|prolific|ch340|cp210|ftdi|serial port|communications port/, 'منفذ تسلسلي' + comLabel, 'serial'],
    [/mtp|ptp|mass storage/, 'نقل ملفات/تخزين', 'storage'],
    [/android/, 'جهاز Android' + comLabel, 'android']
  ];
  for (const [re, label, kind] of rules) {
    if (re.test(low)) return { label, kind, com: com ? 'COM' + com : '' };
  }
  // تصنيف بالمعرّفات المعروفة إذا كان الاسم عاماً
  if (vid === '0e8d' && pid === '2000') return { label: 'منفذ MTK Preloader' + comLabel, kind: 'preloader', com: com ? 'COM' + com : '' };
  if (vid === '0e8d' && pid === '0003') return { label: 'منفذ MTK BootROM (BROM)' + comLabel, kind: 'brom', com: com ? 'COM' + com : '' };
  if (vid === '05c6' && pid === '9008') return { label: 'Qualcomm EDL 9008' + comLabel, kind: 'edl', com: com ? 'COM' + com : '' };
  if (vid === '0e8d') return { label: 'منفذ MTK' + comLabel, kind: 'mtk', com: com ? 'COM' + com : '' };
  if (VID_NAMES[vid]) return { label: VID_NAMES[vid] + comLabel, kind: 'known', com: com ? 'COM' + com : '' };
  if (com) return { label: 'منفذ COM' + com, kind: 'com', com: 'COM' + com };
  return { label: 'جهاز USB', kind: 'usb', com: '' };
}

const STATE_AR = {
  'Not shared': 'غير مشارك',
  'Shared': 'مشارك',
  'Attached': 'متصل/قيد الاستخدام'
};

// تحليل مخرجات usbipd list إلى أجهزة مصنفة
function parseUsbipdList(raw) {
  const devices = [];
  for (const line of String(raw || '').split(/\r?\n/)) {
    const m = line.match(/^(\d+-\d+)\s+([0-9a-fA-F]{4}:[0-9a-fA-F]{4})\s+(.+?)\s{2,}(Not shared|Shared|Attached.*)$/);
    if (!m) continue;
    const [, busId, vidPid, name, state] = m;
    const c = classifyDevice(name.trim(), vidPid);
    devices.push({
      busId,
      vidPid: vidPid.toLowerCase(),
      name: name.trim(),
      label: c.label,
      kind: c.kind,
      com: c.com,
      state: state.trim(),
      stateAr: STATE_AR[state.trim()] || state.trim(),
      shared: /^Shared/.test(state.trim())
    });
  }
  return devices;
}

// ===== قسم USB =====
// قراءة المنافذ مباشرة: usbipd list يعرض الأجهزة وحالة المشاركة
ipcMain.handle('usb:list', async () => {
  const r = await run(USBIPD, ['list']);
  if (!r.ok && /not recognized|ENOENT/i.test(r.error + r.stderr)) {
    return { ok: false, missing: true, message: 'برنامج usbipd-win غير مثبت على هذا الحاسوب.' };
  }
  const raw = r.stdout || r.stderr;
  return { ok: r.ok, raw, devices: parseUsbipdList(raw), admin: await isAdmin() };
});

// مشاركة منفذ بضغطة زر: bind ثم attach محلياً ليصبح متاحاً عبر الشبكة
ipcMain.handle('usb:share', async (_e, busId) => {
  if (!/^\d+-\d+$/.test(String(busId || ''))) {
    return { ok: false, message: 'رقم منفذ غير صحيح.' };
  }
  const bind = await run(USBIPD, ['bind', '--busid', busId, '--force']);
  if (!bind.ok) return { ok: false, message: bind.stderr || bind.error };
  return { ok: true, message: 'تمت مشاركة المنفذ ' + busId + ' بنجاح.' };
});

ipcMain.handle('usb:unshare', async (_e, busId) => {
  if (!/^\d+-\d+$/.test(String(busId || ''))) {
    return { ok: false, message: 'رقم منفذ غير صحيح.' };
  }
  const r = await run(USBIPD, ['unbind', '--busid', busId]);
  return { ok: r.ok, message: r.ok ? 'أُلغيت مشاركة المنفذ ' + busId + '.' : (r.stderr || r.error) };
});

// حالة ZeroTier: zerotier-cli info و listnetworks إن توفر
ipcMain.handle('usb:zerotier', async () => {
  const info = await run('zerotier-cli', ['info'], 10000);
  if (!info.ok && /not recognized|ENOENT/i.test(info.error + info.stderr)) {
    return { ok: false, missing: true, message: 'برنامج ZeroTier غير مثبت أو غير مضاف لمسار النظام.' };
  }
  const nets = await run('zerotier-cli', ['listnetworks'], 10000);
  return { ok: info.ok, info: info.stdout, networks: nets.stdout };
});

// ===== قسم Fastboot Reader =====
ipcMain.handle('fastboot:devices', async () => {
  const r = await run(FASTBOOT, ['devices'], 15000);
  if (!r.ok && /not recognized|ENOENT/i.test(r.error + r.stderr)) {
    return { ok: false, missing: true, message: 'أداة fastboot غير موجودة. ضعها بجانب التطبيق أو ثبّت تعريفات الجهاز.' };
  }
  const lines = r.stdout.split(/\r?\n/).filter(Boolean);
  return { ok: true, devices: lines.map((l) => l.split(/\s+/)[0]) };
});

// قراءة معلومات الجهاز و SN
ipcMain.handle('fastboot:info', async () => {
  const vars = ['serialno', 'product', 'version-bootloader', 'secure', 'unlocked'];
  const out = {};
  for (const v of vars) {
    const r = await run(FASTBOOT, ['getvar', v], 15000);
    const text = (r.stderr + '\n' + r.stdout);
    const m = text.match(new RegExp(v + ':\\s*(.+)'));
    out[v] = m ? m[1].trim() : '';
  }
  if (!out.serialno) {
    return { ok: false, message: 'لم يُقرأ الجهاز. تأكد أنه بوضع Fastboot وموصول بالكيبل ومثبتة تعريفاته.', info: out };
  }
  return { ok: true, info: out };
});

// إرسال FRP Key: أمر الفتح الخاص بأجهزة Honor عبر fastboot oem frp-unlock
// ملاحظة: صيغة الأمر قد تختلف بحسب الموديل، وتحتاج اختباراً على جهاز حقيقي.
ipcMain.handle('fastboot:frpUnlock', async (_e, key) => {
  const k = String(key || '').trim();
  if (!k) return { ok: false, message: 'أدخل FRP Key أولاً.' };
  const r = await run(FASTBOOT, ['oem', 'frp-unlock', k], 30000);
  const text = (r.stdout + '\n' + r.stderr).toLowerCase();
  if (r.ok && /(okay|success|unlocked)/.test(text) && !/fail|error/.test(text)) {
    return { ok: true, message: 'نجحت العملية، تم فتح FRP بنجاح.' };
  }
  return {
    ok: false,
    message: 'خطأ: الكود غير صحيح أو الجهاز ليس بالوضع المناسب. تأكد من الكود ووضع Fastboot ثم حاول مجدداً.',
    detail: (r.stderr || r.stdout || r.error)
  };
});

ipcMain.handle('clipboard:copy', async (_e, text) => {
  clipboard.writeText(String(text || ''));
  return { ok: true };
});

ipcMain.handle('store:url', async () => STORE_URL);
