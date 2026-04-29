"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.setPendingReminder = setPendingReminder;
exports.clearPendingStates = clearPendingStates;
exports.handleMessage = handleMessage;
const db = __importStar(require("../db/database"));
const defaults_1 = require("../config/defaults");
const time_1 = require("../config/time");
const logger_1 = require("../logger");
const metrics_1 = require("../metrics");
const messageBody_1 = require("../utils/messageBody");
const scheduler_1 = require("./scheduler");
const whatsapp_1 = require("./whatsapp");
const ADMIN_COMMANDS = [
    '#users',
    '#adduser',
    '#removeuser',
    '#broadcast',
    '#setdefault',
    '#statuspegawai',
    '#libur',
    '#test',
];
function normalizePhone(rawPhone) {
    if (rawPhone.startsWith('0'))
        return `62${rawPhone.slice(1)}`;
    return rawPhone;
}
async function resolvePhone(msg) {
    const contact = await msg.getContact();
    const base = contact.number || contact.id?.user || msg.from.split('@')[0] || '';
    return normalizePhone(base);
}
async function shouldSkipRateLimit(phone, body) {
    if (['1', '2', '3', '4'].includes(body))
        return true;
    if (/^leave_(ok|no)_\d+$/.test(body))
        return true;
    const pending = await db.getPendingReminderContext(phone, (0, time_1.getCurrentDate)());
    if (pending)
        return true;
    const flow = await db.getFlowState(phone);
    return flow?.kind === 'registration';
}
async function handleRegistration(msg, phone, body) {
    if (body.startsWith('#')) {
        await msg.reply('Selesaikan pendaftaran dulu dengan mengirimkan nama lengkap.');
        return;
    }
    const name = body.trim();
    if (name.length < 2 || /^\d+$/.test(name)) {
        await msg.reply(defaults_1.defaults.MESSAGES.REGISTRATION_INVALID);
        return;
    }
    await db.upsertUser(phone, name, phone === defaults_1.defaults.PRIMARY_ADMIN ? 'admin' : 'user');
    await db.clearFlowState(phone);
    await msg.reply(`Pendaftaran berhasil. Selamat datang, ${name}. Ketik #help untuk panduan.`);
}
async function cmdHelp(msg, phone) {
    const isAdmin = await db.isAdmin(phone);
    const lines = [
        'Panduan Reminder Presensi BPS',
        '',
        'Perintah user:',
        '- #help',
        '- #status',
        '- #jadwal',
        '- #setwaktu pagi/sore HH:MM',
        '- #hari [1,2,3,4,5]',
        '- #maxpengingat [1-10|reset]',
        '- #nama [Nama Baru]',
        '- #pause',
        '- #resume',
        '- #riwayat',
        '- #izin [tanggal/range] alasan',
        '- #waktu',
        '- #rekapmingguan',
        '',
        'Quick reply reminder:',
        '- 1 = Sudah absen',
        '- 2 = Ingatkan nanti',
        '- 3 = Cuti',
        '- 4 = Perjadin',
    ];
    if (isAdmin) {
        lines.push('', 'Perintah admin:', '- #users', '- #adduser', '- #removeuser', '- #broadcast', '- #setdefault', '- #libur', '- #statuspegawai', '- #test');
    }
    await msg.reply(lines.join('\n'));
}
async function cmdStatus(msg, phone) {
    const user = await db.getUser(phone);
    const name = user?.name ?? phone;
    const date = (0, time_1.getCurrentDate)();
    const holiday = await db.getHoliday(date);
    const leave = await db.getActiveLeaves(phone, date);
    const pagi = await db.getAttendanceToday(phone, 'pagi', date);
    const sore = await db.getAttendanceToday(phone, 'sore', date);
    if (holiday) {
        await msg.reply([
            'Status hari ini:',
            `- User: ${name}`,
            `- Tanggal: ${date}`,
            `- Hari libur: ${holiday.name}`,
            '- Reminder dilewati pada hari libur.',
        ].join('\n'));
        return;
    }
    if (leave.length > 0) {
        await msg.reply([
            'Status hari ini:',
            `- User: ${name}`,
            `- Tanggal: ${date}`,
            `- Izin/Cuti: ${leave[0].reason}`,
            '- Reminder dinonaktifkan pada periode izin yang disetujui.',
        ].join('\n'));
        return;
    }
    await msg.reply([
        'Status saat ini:',
        `- User: ${name}`,
        `- Tanggal: ${date}`,
        `- Waktu: ${(0, time_1.getCurrentTime)()}`,
        `- Pagi: ${pagi ? `sudah (${pagi.confirmed_at})` : 'belum'}`,
        `- Sore: ${sore ? `sudah (${sore.confirmed_at})` : 'belum'}`,
    ].join('\n'));
}
async function cmdWaktu(msg) {
    await msg.reply(`Waktu sistem: ${(0, time_1.getCurrentDate)()} ${(0, time_1.getCurrentTime)()} WITA`);
}
async function cmdJadwal(msg, phone) {
    const user = await db.getUser(phone);
    if (!user) {
        await msg.reply('User tidak ditemukan.');
        return;
    }
    let hariKerja = [...defaults_1.defaults.HARI_KERJA];
    try {
        hariKerja = JSON.parse(user.hari_kerja ?? JSON.stringify(defaults_1.defaults.HARI_KERJA));
    }
    catch {
        // keep default
    }
    const hariText = hariKerja.map((d) => defaults_1.defaults.HARI_NAMES[d]).join(', ');
    await msg.reply([
        'Jadwal reminder:',
        `- Pagi: ${user.reminder_pagi ?? defaults_1.defaults.REMINDER_PAGI}`,
        `- Sore: ${user.reminder_sore ?? defaults_1.defaults.REMINDER_SORE}`,
        `- Hari kerja: ${hariText}`,
        `- Max pengingat susulan: ${user.max_followups ?? 1}`,
    ].join('\n'));
}
function isValidTime(value) {
    if (!/^\d{2}:\d{2}$/.test(value))
        return false;
    const [h, m] = value.split(':').map(Number);
    return h >= 0 && h <= 23 && m >= 0 && m <= 59;
}
async function cmdSetWaktu(msg, phone, body) {
    const parts = body.split(/\s+/);
    if (parts.length < 3) {
        await msg.reply('Format: #setwaktu <pagi|sore> <HH:MM>');
        return;
    }
    const type = parts[1]?.toLowerCase();
    const value = parts[2];
    if (type !== 'pagi' && type !== 'sore') {
        await msg.reply('Tipe waktu harus pagi atau sore.');
        return;
    }
    if (!isValidTime(value)) {
        await msg.reply('Format waktu tidak valid, gunakan HH:MM.');
        return;
    }
    const field = type === 'pagi' ? 'reminder_pagi' : 'reminder_sore';
    await db.updateUserSetting(phone, field, value);
    await msg.reply(`Waktu reminder ${type} diatur ke ${value}.`);
}
async function cmdHari(msg, phone, body) {
    const parts = body.split(/\s+/);
    if (parts.length < 2) {
        const user = await db.getUser(phone);
        const raw = user?.hari_kerja ?? JSON.stringify(defaults_1.defaults.HARI_KERJA);
        let days = [...defaults_1.defaults.HARI_KERJA];
        try {
            days = JSON.parse(raw);
        }
        catch {
            // keep default
        }
        await msg.reply(`Hari kerja aktif: ${days.map((d) => defaults_1.defaults.HARI_NAMES[d]).join(', ')}`);
        return;
    }
    const csv = parts[1].split(',').map((v) => Number.parseInt(v, 10));
    const valid = csv.length > 0 && csv.every((v) => Number.isInteger(v) && v >= 1 && v <= 7);
    if (!valid) {
        await msg.reply('Format #hari tidak valid. Gunakan angka 1..7, contoh: #hari 1,2,3,4,5');
        return;
    }
    const jsDays = csv.map((v) => (v === 7 ? 0 : v));
    await db.updateUserSetting(phone, 'hari_kerja', JSON.stringify(jsDays));
    await msg.reply(`Hari kerja diperbarui: ${jsDays.map((d) => defaults_1.defaults.HARI_NAMES[d]).join(', ')}`);
}
async function cmdMaxPengingat(msg, phone, body) {
    const parts = body.split(/\s+/);
    if (parts.length < 2) {
        const user = await db.getUser(phone);
        await msg.reply(`Max pengingat susulan saat ini: ${user?.max_followups ?? 1}`);
        return;
    }
    const value = parts[1]?.toLowerCase();
    if (value === 'reset' || value === 'default') {
        await db.updateUserSetting(phone, 'max_followups', 1);
        await msg.reply('Max pengingat susulan direset ke default (1).');
        return;
    }
    const count = Number.parseInt(value, 10);
    if (Number.isNaN(count) || count < 1 || count > 10) {
        await msg.reply('Nilai maxpengingat harus 1-10 atau reset.');
        return;
    }
    await db.updateUserSetting(phone, 'max_followups', count);
    await msg.reply(`Max pengingat susulan diatur ke ${count}.`);
}
async function cmdNama(msg, phone, body) {
    const nameInput = body.slice('#nama'.length).trim();
    if (!nameInput) {
        const user = await db.getUser(phone);
        await msg.reply(`Nama saat ini: ${user?.name ?? '-'}`);
        return;
    }
    if (nameInput.length < 2) {
        await msg.reply('Nama minimal 2 karakter.');
        return;
    }
    const user = await db.getUser(phone);
    if (!user) {
        await msg.reply('User belum terdaftar.');
        return;
    }
    await db.upsertUser(phone, nameInput, user.role);
    await msg.reply(`Nama berhasil diubah menjadi ${nameInput}.`);
}
async function cmdPause(msg, phone) {
    await db.updateUserSetting(phone, 'is_active', false);
    await msg.reply('Reminder dinonaktifkan sementara. Gunakan #resume untuk mengaktifkan kembali.');
}
async function cmdResume(msg, phone) {
    await db.updateUserSetting(phone, 'is_active', true);
    await msg.reply('Reminder diaktifkan kembali.');
}
async function cmdRiwayat(msg, phone) {
    const rows = await db.getAttendanceHistory(phone, 14);
    if (rows.length === 0) {
        await msg.reply('Belum ada riwayat absen.');
        return;
    }
    const lines = ['Riwayat absen:'];
    rows.forEach((row, idx) => {
        lines.push(`${idx + 1}. ${row.date} ${row.type} - ${row.confirmed_at} (${row.method})`);
    });
    await msg.reply(lines.join('\n'));
}
async function notifyLeaveRequestAdmins(leaveId, userPhone, startDate, endDate, reason) {
    const user = await db.getUser(userPhone);
    const name = user?.name ?? userPhone;
    const admins = await db.getAllAdmins();
    const targets = new Set();
    if (defaults_1.defaults.PRIMARY_ADMIN)
        targets.add(defaults_1.defaults.PRIMARY_ADMIN);
    for (const admin of admins) {
        if (admin.phone)
            targets.add(admin.phone);
    }
    const text = [
        'Izin menunggu persetujuan',
        `User: ${name} (${userPhone})`,
        `Periode: ${startDate} s/d ${endDate}`,
        `Alasan: ${reason}`,
        '',
        `Balas leave_ok_${leaveId} untuk setujui`,
        `Balas leave_no_${leaveId} untuk tolak`,
    ].join('\n');
    for (const to of targets) {
        await whatsapp_1.wa.sendMessage(to, text);
    }
}
async function handleLeaveApproval(msg, adminPhone, action, leaveId) {
    if (!(await db.isAdmin(adminPhone))) {
        await msg.reply('Hanya admin yang bisa memproses persetujuan izin.');
        return;
    }
    const row = await db.getLeaveById(leaveId);
    if (!row || row.status !== 'pending') {
        await msg.reply('Permintaan izin tidak ditemukan atau sudah diproses.');
        return;
    }
    if (action === 'leave_no') {
        await db.setLeaveStatus(leaveId, 'cancelled');
        await whatsapp_1.wa.sendMessage(row.phone, `Izin ditolak admin untuk periode ${row.start_date} s/d ${row.end_date}.`);
        await msg.reply('Permintaan izin ditolak.');
        return;
    }
    await db.setLeaveStatus(leaveId, 'approved');
    await (0, scheduler_1.stopAutoResend)(row.phone, 'pagi', row.start_date);
    await (0, scheduler_1.stopAutoResend)(row.phone, 'sore', row.start_date);
    await whatsapp_1.wa.sendMessage(row.phone, `Izin disetujui admin untuk periode ${row.start_date} s/d ${row.end_date}.`);
    await msg.reply('Permintaan izin disetujui.');
}
async function cmdIzin(msg, phone, body) {
    const text = body.slice('#izin'.length).trim();
    if (!text) {
        const leaves = await db.getAllLeaves(phone);
        if (leaves.length === 0) {
            await msg.reply('Belum ada izin tercatat. Contoh: #izin 2026-04-25 Sakit');
            return;
        }
        const lines = ['Riwayat izin:'];
        leaves.slice(0, 10).forEach((leave, idx) => {
            lines.push(`${idx + 1}. ${leave.start_date} s/d ${leave.end_date} - ${leave.reason} (${leave.status})`);
        });
        await msg.reply(lines.join('\n'));
        return;
    }
    if (text.toLowerCase().startsWith('batal')) {
        const leaves = await db.getAllLeaves(phone);
        const active = leaves.filter((leave) => leave.status === 'approved' || leave.status === 'pending');
        if (active.length === 0) {
            await msg.reply('Tidak ada izin aktif untuk dibatalkan.');
            return;
        }
        const parts = text.split(/\s+/);
        const selected = Number.parseInt(parts[1] ?? '', 10);
        if (Number.isNaN(selected)) {
            const lines = ['Pilih izin yang ingin dibatalkan:'];
            active.forEach((leave, index) => {
                lines.push(`${index + 1}. ${leave.start_date} s/d ${leave.end_date} (${leave.reason})`);
            });
            lines.push('Gunakan: #izin batal <nomor>');
            await msg.reply(lines.join('\n'));
            return;
        }
        const target = active[selected - 1];
        if (!target) {
            await msg.reply(`Nomor tidak valid. Pilih 1 sampai ${active.length}.`);
            return;
        }
        await db.cancelLeave(target.id, phone);
        await msg.reply(`Izin dibatalkan untuk ${target.start_date} s/d ${target.end_date}.`);
        return;
    }
    const parts = text.split(/\s+/);
    const dateInput = parts[0];
    const reason = parts.slice(1).join(' ');
    if (!reason) {
        await msg.reply('Alasan izin harus diisi. Contoh: #izin 2026-04-25 Sakit');
        return;
    }
    let startDate = dateInput;
    let endDate = dateInput;
    if (dateInput.includes('..')) {
        const [start, end] = dateInput.split('..');
        startDate = start;
        if (end.includes('-'))
            endDate = end;
        else {
            const [year, month] = start.split('-');
            endDate = `${year}-${month}-${end.padStart(2, '0')}`;
        }
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
        await msg.reply('Format tanggal tidak valid. Gunakan YYYY-MM-DD atau YYYY-MM-DD..DD');
        return;
    }
    if (endDate < startDate) {
        await msg.reply('Tanggal akhir tidak boleh sebelum tanggal mulai.');
        return;
    }
    const overlap = await db.findOverlappingLeave(phone, startDate, endDate);
    if (overlap) {
        await msg.reply('Ada izin lain yang overlap pada periode tersebut.');
        return;
    }
    const status = 'pending';
    const leaveId = await db.addLeaveRequest(phone, startDate, endDate, reason, status);
    await notifyLeaveRequestAdmins(leaveId, phone, startDate, endDate, reason);
    await msg.reply(`Permintaan izin dikirim ke admin.\nPeriode: ${startDate} s/d ${endDate}\nAlasan: ${reason}`);
}
async function cmdUsers(msg) {
    const users = await db.getAllUsers();
    if (users.length === 0) {
        await msg.reply('Belum ada user terdaftar.');
        return;
    }
    const lines = [`Daftar user (${users.length}):`];
    users.slice(0, 50).forEach((user, idx) => {
        lines.push(`${idx + 1}. ${user.name} (${user.phone}) [${user.role}] ${user.is_active ? 'aktif' : 'nonaktif'}`);
    });
    await msg.reply(lines.join('\n'));
}
async function cmdAddUser(msg, body) {
    const parts = body.split(/\s+/);
    if (parts.length < 3) {
        await msg.reply('Format: #adduser 628xxxx Nama Lengkap');
        return;
    }
    let phone = parts[1].replace(/^\+/, '');
    if (phone.startsWith('0'))
        phone = `62${phone.slice(1)}`;
    if (!/^62\d{8,13}$/.test(phone)) {
        await msg.reply('Nomor tidak valid. Gunakan format 62xxxx');
        return;
    }
    const name = parts.slice(2).join(' ');
    await db.upsertUser(phone, name, 'user');
    await msg.reply(`User ${name} (${phone}) berhasil ditambahkan/diperbarui.`);
}
async function cmdRemoveUser(msg, body) {
    const parts = body.split(/\s+/);
    if (parts.length < 2) {
        await msg.reply('Format: #removeuser 628xxxx');
        return;
    }
    let phone = parts[1].replace(/^\+/, '');
    if (phone.startsWith('0'))
        phone = `62${phone.slice(1)}`;
    const user = await db.getUser(phone);
    if (!user) {
        await msg.reply('User tidak ditemukan.');
        return;
    }
    if (user.role === 'admin') {
        await msg.reply('User admin tidak dapat dihapus via command ini.');
        return;
    }
    await db.removeUser(phone);
    await msg.reply(`User ${user.name} (${phone}) dihapus.`);
}
async function cmdBroadcast(msg, senderPhone, body) {
    const text = body.slice('#broadcast'.length).trim();
    if (!text) {
        await msg.reply('Format: #broadcast <pesan>');
        return;
    }
    const users = await db.getAllActiveUsers();
    let sent = 0;
    for (const user of users) {
        if (user.phone === senderPhone || user.phone === defaults_1.defaults.BOT_PHONE)
            continue;
        const ok = await whatsapp_1.wa.sendMessage(user.phone, `📢 *[BROADCAST]*\n\n${text}`);
        if (ok)
            sent += 1;
    }
    await msg.reply(`Broadcast selesai. Terkirim ke ${sent} user.`);
}
async function cmdSetDefault(msg, body) {
    const parts = body.split(/\s+/);
    if (parts.length < 3) {
        const pagi = await db.getDefaultReminderPagi();
        const sore = await db.getDefaultReminderSore();
        await msg.reply(`Default saat ini\n- Pagi: ${pagi}\n- Sore: ${sore}\nFormat: #setdefault <pagi|sore> <HH:MM>`);
        return;
    }
    const type = parts[1].toLowerCase();
    const value = parts[2];
    if (type !== 'pagi' && type !== 'sore') {
        await msg.reply('Tipe harus pagi atau sore.');
        return;
    }
    if (!isValidTime(value)) {
        await msg.reply('Format waktu tidak valid. Gunakan HH:MM.');
        return;
    }
    const result = await db.setDefaultReminderTime(type, value);
    await msg.reply(`Default ${type} diubah ${result.oldDefault} -> ${result.newDefault}. User ter-update: ${result.updatedCount}.`);
}
async function cmdLibur(msg, body) {
    const text = body.slice('#libur'.length).trim();
    if (!text) {
        const holidays = await db.getUpcomingHolidays(10);
        if (holidays.length === 0) {
            await msg.reply('Belum ada hari libur tercatat.');
            return;
        }
        const lines = ['Hari libur mendatang:'];
        holidays.forEach((holiday) => {
            lines.push(`- ${holiday.date}: ${holiday.name}`);
        });
        await msg.reply(lines.join('\n'));
        return;
    }
    const parts = text.split(/\s+/);
    const date = parts[0];
    const name = parts.slice(1).join(' ');
    if (!name || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        await msg.reply('Format: #libur YYYY-MM-DD Keterangan');
        return;
    }
    await db.addHoliday(date, name, false);
    await msg.reply(`Hari libur ditambahkan: ${date} - ${name}`);
}
async function cmdStatusPegawai(msg) {
    const users = await db.getAllUsers();
    const date = (0, time_1.getCurrentDate)();
    let hadirPagi = 0;
    let hadirSore = 0;
    for (const user of users) {
        if (!user.phone)
            continue;
        const pagi = await db.getAttendanceToday(user.phone, 'pagi', date);
        const sore = await db.getAttendanceToday(user.phone, 'sore', date);
        if (pagi)
            hadirPagi += 1;
        if (sore)
            hadirSore += 1;
    }
    await msg.reply([
        `Status pegawai ${date}`,
        `- Total user: ${users.length}`,
        `- Hadir pagi: ${hadirPagi}`,
        `- Hadir sore: ${hadirSore}`,
    ].join('\n'));
}
async function cmdTest(msg, phone, body) {
    const parts = body.toLowerCase().split(/\s+/);
    const type = (parts[1] === 'sore' ? 'sore' : 'pagi');
    const user = await db.getUser(phone);
    const name = user?.name ?? phone;
    const max = user?.max_followups ?? 1;
    const ok = await (0, scheduler_1.sendReminder)(phone, type, name, max);
    if (ok) {
        await msg.reply(`Reminder test ${type} berhasil dikirim.`);
    }
    else {
        await msg.reply('Gagal mengirim reminder test. Pastikan koneksi WhatsApp siap.');
    }
}
async function handleQuickReply(msg, phone, body) {
    const user = await db.getUser(phone);
    const name = user?.name ?? 'kamu';
    const currentDate = (0, time_1.getCurrentDate)();
    const currentType = await db.getPendingReminderContext(phone, currentDate);
    const reminderType = currentType ?? 'pagi';
    if (body === '1') {
        const existing = await db.getAttendanceToday(phone, reminderType, currentDate);
        if (existing) {
            await msg.reply(defaults_1.defaults.MESSAGES.ALREADY_CONFIRMED
                .replace('{type}', reminderType)
                .replace('{time}', existing.confirmed_at));
            return;
        }
        const confirmed = await db.confirmAttendance(phone, reminderType, 'manual', currentDate, (0, time_1.getCurrentTime)());
        await db.clearPendingReminderContext(phone, currentDate);
        await (0, scheduler_1.stopAutoResend)(phone, reminderType, currentDate);
        await msg.reply(defaults_1.defaults.MESSAGES.CONFIRMED
            .replace('{type}', reminderType)
            .replace('{name}', name)
            .replace('{time}', confirmed.confirmed_at));
        return;
    }
    if (body === '2') {
        await msg.reply(defaults_1.defaults.MESSAGES.SNOOZED.replace('{name}', name));
        return;
    }
    if (body === '3') {
        await msg.reply('Flow cuti cepat diterima. Tahap leave flow detail akan diimplementasikan berikutnya.');
        return;
    }
    await msg.reply('Flow perjadin cepat diterima. Tahap leave flow detail akan diimplementasikan berikutnya.');
}
async function setPendingReminder(phone, type) {
    await db.setPendingReminderContext(phone, type, (0, time_1.getCurrentDate)());
}
async function clearPendingStates() {
    await db.clearAllPendingReminderContexts();
}
async function handleCommand(msg, phone, body) {
    const cmd = body.toLowerCase().split(/\s+/)[0];
    if (ADMIN_COMMANDS.includes(cmd) && !(await db.isAdmin(phone))) {
        await msg.reply('Perintah ini khusus admin.');
        return;
    }
    if (cmd === '#help') {
        await cmdHelp(msg, phone);
        return;
    }
    if (cmd === '#status') {
        await cmdStatus(msg, phone);
        return;
    }
    if (cmd === '#jadwal') {
        await cmdJadwal(msg, phone);
        return;
    }
    if (cmd === '#setwaktu') {
        await cmdSetWaktu(msg, phone, body);
        return;
    }
    if (cmd === '#hari') {
        await cmdHari(msg, phone, body);
        return;
    }
    if (cmd === '#maxpengingat') {
        await cmdMaxPengingat(msg, phone, body);
        return;
    }
    if (cmd === '#izin') {
        await cmdIzin(msg, phone, body);
        return;
    }
    if (cmd === '#waktu') {
        await cmdWaktu(msg);
        return;
    }
    if (cmd === '#nama') {
        await cmdNama(msg, phone, body);
        return;
    }
    if (cmd === '#pause') {
        await cmdPause(msg, phone);
        return;
    }
    if (cmd === '#resume') {
        await cmdResume(msg, phone);
        return;
    }
    if (cmd === '#riwayat') {
        await cmdRiwayat(msg, phone);
        return;
    }
    if (cmd === '#users') {
        await cmdUsers(msg);
        return;
    }
    if (cmd === '#adduser') {
        await cmdAddUser(msg, body);
        return;
    }
    if (cmd === '#removeuser') {
        await cmdRemoveUser(msg, body);
        return;
    }
    if (cmd === '#broadcast') {
        await cmdBroadcast(msg, phone, body);
        return;
    }
    if (cmd === '#setdefault') {
        await cmdSetDefault(msg, body);
        return;
    }
    if (cmd === '#libur') {
        await cmdLibur(msg, body);
        return;
    }
    if (cmd === '#statuspegawai') {
        await cmdStatusPegawai(msg);
        return;
    }
    if (cmd === '#test') {
        await cmdTest(msg, phone, body);
        return;
    }
    if (cmd === defaults_1.defaults.WEEKLY_RECAP_CMD) {
        await msg.reply('Fitur rekap mingguan akan diimplementasikan pada tahap scheduler report.');
        return;
    }
    await msg.reply('Perintah belum tersedia. Ketik #help untuk melihat daftar perintah.');
}
async function handleMessage(msg) {
    if (msg.from.endsWith('@g.us'))
        return;
    if (msg.from === 'status@broadcast')
        return;
    const body = (0, messageBody_1.extractBody)(msg);
    const phone = await resolvePhone(msg);
    const interactive = (0, messageBody_1.getInteractivePayload)(msg);
    const correlationId = msg.id || `${phone}-${Date.now()}`;
    logger_1.logger.info({ correlationId, from: msg.from, phone, body, interactive }, '[Handler] Message received');
    const skipRate = await shouldSkipRateLimit(phone, body);
    if (!skipRate) {
        const limit = await db.checkRateLimit(phone, defaults_1.defaults.RATE_LIMIT_MAX_MESSAGES, defaults_1.defaults.RATE_LIMIT_WINDOW_SECONDS);
        if (!limit.allowed) {
            metrics_1.metrics.rateLimitDenied.inc();
            await msg.reply(defaults_1.defaults.MESSAGES.RATE_LIMIT_EXCEEDED.replace('{seconds}', String(limit.resetIn)));
            return;
        }
    }
    const flow = await db.getFlowState(phone);
    if (flow?.kind === 'registration') {
        await handleRegistration(msg, phone, body);
        return;
    }
    const user = await db.getUser(phone);
    if (interactive && /^(leave_ok|leave_no)_\d+$/.test(interactive)) {
        const match = /^(leave_ok|leave_no)_(\d+)$/.exec(interactive);
        if (match) {
            const action = match[1];
            const leaveId = Number.parseInt(match[2], 10);
            await handleLeaveApproval(msg, phone, action, leaveId);
            return;
        }
    }
    if (!user) {
        await db.saveFlowState(phone, 'registration', {});
        await msg.reply(defaults_1.defaults.MESSAGES.REGISTRATION_WELCOME);
        return;
    }
    if (['1', '2', '3', '4'].includes(body)) {
        await handleQuickReply(msg, phone, body);
        return;
    }
    if (body.startsWith('#')) {
        await handleCommand(msg, phone, body);
        return;
    }
    if (body.length > 0) {
        await msg.reply('Ketik #help untuk melihat panduan perintah.');
    }
}
