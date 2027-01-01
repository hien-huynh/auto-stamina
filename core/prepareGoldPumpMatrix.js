const fs = require("fs");
const supabase = require("./supabaseClient");
const { formatMatrixLabel } = require("./prepareMatrix");
const { HIRE_CONFIG_PREFIX, normalizePumpConfig } = require("../tasks/guildHire");

function getVietnamHour(nowDate = new Date()) {
    const dt = nowDate instanceof Date ? nowDate : new Date(nowDate);
    return new Date(dt.getTime() + 7 * 3600 * 1000).getUTCHours();
}

async function resolveGoldPumpMatrices({
    ownerId = "",
    targetAccountId = "",
    forceAllHours = false,
    nowDate = new Date(),
    sb = supabase
} = {}) {
    const cleanOwner = String(ownerId || "").trim();
    const cleanTarget = String(targetAccountId || "").trim();
    const vnHour = getVietnamHour(nowDate);

    if (!sb || !sb.hasConfig()) {
        return { clones: [], owners: [], vnHour, skippedByHour: [] };
    }

    const configMap = await sb.getAppSettingsByPrefix(HIRE_CONFIG_PREFIX);
    const activeAccounts = cleanTarget ? [] : await sb.getActiveAccounts(cleanOwner);
    const accById = new Map();
    for (const acc of activeAccounts) {
        accById.set(String(acc.id), acc);
    }

    const clones = [];
    const owners = [];
    const ownerSeen = new Set();
    const skippedByHour = [];

    async function getAccountCached(id) {
        const key = String(id || "").trim();
        if (!key) return null;
        if (accById.has(key)) return accById.get(key);
        const fetched = await sb.getAccountById(key);
        if (fetched) accById.set(key, fetched);
        return fetched || null;
    }

    async function registerOwnerIfEligible(cloneAcc, cfg) {
        if (!cfg.autoRehireOwner || !cfg.ownerAccountId) return;
        if (String(cfg.ownerAccountId) === String(cloneAcc.id)) return;
        if (ownerSeen.has(String(cfg.ownerAccountId))) return;

        const ownerAcc = await getAccountCached(cfg.ownerAccountId);
        if (!ownerAcc) return;
        if (cloneAcc.owner_id && ownerAcc.owner_id && cloneAcc.owner_id !== ownerAcc.owner_id) {
            return;
        }
        ownerSeen.add(String(ownerAcc.id));
        owners.push({
            id: String(ownerAcc.id),
            target_id: String(ownerAcc.id),
            label: formatMatrixLabel(ownerAcc)
        });
    }

    if (cleanTarget) {
        const cloneAcc = await getAccountCached(cleanTarget);
        if (cloneAcc) {
            const rawCfg = configMap[`${HIRE_CONFIG_PREFIX}${cloneAcc.id}`];
            const cfg = normalizePumpConfig(rawCfg);
            if (cfg.ownerPlayerId > 0 || cfg.ownerName) {
                clones.push({
                    id: String(cloneAcc.id),
                    target_id: String(cloneAcc.id),
                    label: formatMatrixLabel(cloneAcc)
                });
                await registerOwnerIfEligible(cloneAcc, cfg);
            }
        }
        return { clones, owners, vnHour, skippedByHour };
    }

    for (const acc of activeAccounts) {
        const rawCfg = configMap[`${HIRE_CONFIG_PREFIX}${acc.id}`];
        if (!rawCfg || typeof rawCfg !== "object") continue;
        const cfg = normalizePumpConfig(rawCfg);
        if (!cfg.enabled || (!cfg.ownerPlayerId && !cfg.ownerName)) continue;

        if (!forceAllHours && !cfg.allowedHours.includes(vnHour)) {
            skippedByHour.push({
                id: String(acc.id),
                label: formatMatrixLabel(acc),
                allowedHours: cfg.allowedHours
            });
            continue;
        }

        clones.push({
            id: String(acc.id),
            target_id: String(acc.id),
            label: formatMatrixLabel(acc)
        });
        await registerOwnerIfEligible(acc, cfg);
    }

    return { clones, owners, vnHour, skippedByHour };
}

function writeGoldPumpOutputs({ clones, owners }) {
    const cList = Array.isArray(clones) ? clones : [];
    const oList = Array.isArray(owners) ? owners : [];
    const hasClones = cList.length > 0;
    const hasOwners = oList.length > 0;
    const clonesJson = JSON.stringify(cList);
    const ownersJson = JSON.stringify(oList);

    const outPath = process.env.GITHUB_OUTPUT;
    if (outPath) {
        fs.appendFileSync(outPath, `has_clones=${hasClones ? "true" : "false"}\n`);
        fs.appendFileSync(outPath, `clones=${clonesJson}\n`);
        fs.appendFileSync(outPath, `has_owners=${hasOwners ? "true" : "false"}\n`);
        fs.appendFileSync(outPath, `owners=${ownersJson}\n`);
    }
    return { hasClones, clonesJson, hasOwners, ownersJson };
}

async function main() {
    const forceAll = String(process.env.FORCE_ALL_HOURS || "").trim() === "1"
        || String(process.env.FORCE_ALL_HOURS || "").trim().toLowerCase() === "true";

    const res = await resolveGoldPumpMatrices({
        ownerId: process.env.OWNER_ID || "",
        targetAccountId: process.env.TARGET_ACCOUNT_ID || "",
        forceAllHours: forceAll
    });

    const { hasClones, clonesJson, hasOwners, ownersJson } = writeGoldPumpOutputs(res);
    console.log(`[GOLD-PUMP-MATRIX] Giờ VN hiện tại: ${String(res.vnHour).padStart(2, "0")}:xx`);

    if (res.skippedByHour.length > 0) {
        for (const s of res.skippedByHour) {
            console.log(`   - Bỏ qua [${s.label}] vì giờ ${String(res.vnHour).padStart(2, "0")}h không nằm trong khung giờ cho phép.`);
        }
    }
    if (!hasClones) {
        console.log("[GOLD-PUMP-MATRIX] Không có tài khoản clone nào đủ điều kiện chạy lúc này -> Bỏ qua.");
    } else {
        console.log(`[GOLD-PUMP-MATRIX] Job 1 (Clone bơm Vàng): ${res.clones.map((c) => c.label).join(", ")}`);
    }
    if (hasOwners) {
        console.log(`[GOLD-PUMP-MATRIX] Job 2 (Chủ acc thu Vàng & đặt lại lính): ${res.owners.map((o) => o.label).join(", ")}`);
    }
    if (!process.env.GITHUB_OUTPUT) {
        console.log(`[GOLD-PUMP-CLONES] ${clonesJson}`);
        console.log(`[GOLD-PUMP-OWNERS] ${ownersJson}`);
    }
}

if (require.main === module) {
    main().catch((err) => {
        console.error("[GOLD-PUMP-MATRIX-ERR]", err);
        process.exit(1);
    });
}

module.exports = {
    getVietnamHour,
    resolveGoldPumpMatrices,
    writeGoldPumpOutputs
};
