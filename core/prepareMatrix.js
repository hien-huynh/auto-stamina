const fs = require("fs");
const supabase = require("./supabaseClient");
const { AFK_CONFIG_PREFIX } = require("../tasks/afkDaily");

function formatMatrixLabel(acc) {
    const rawName = String((acc && (acc.label || acc.game_user || acc.id)) || "Account")
        .replace(/[\r\n\t]+/g, " ")
        .trim()
        .slice(0, 40) || "Account";
    const sid = Number(acc && acc.server_id) || 0;
    if (sid > 0 && !new RegExp(`\\bS${sid}\\b`, "i").test(rawName)) {
        return `${rawName} (S${sid})`;
    }
    return rawName;
}

async function resolveMatrixAccounts({
    mode = "normal",
    ownerId = "",
    targetAccountId = "",
    gameUser = ""
} = {}) {
    const runMode = String(mode || "normal").trim().toLowerCase();
    const cleanOwner = String(ownerId || "").trim();
    const cleanTarget = String(targetAccountId || "").trim();
    const cleanGameUser = String(gameUser || "").trim();

    if (!supabase.hasConfig()) {
        if (cleanGameUser) {
            return [{ id: "standalone", target_id: "", label: formatMatrixLabel({ label: cleanGameUser }) }];
        }
        return [];
    }

    if (cleanTarget) {
        const oneAcc = await supabase.getAccountById(cleanTarget);
        if (oneAcc) {
            return [{ id: String(oneAcc.id), target_id: String(oneAcc.id), label: formatMatrixLabel(oneAcc) }];
        }
        // Vẫn trả về target ID để job run báo lỗi rõ ràng từ main.js
        return [{ id: cleanTarget, target_id: cleanTarget, label: cleanTarget.slice(0, 16) }];
    }

    let activeAccounts = await supabase.getActiveAccounts(cleanOwner);

    if (runMode === "afk_daily") {
        const afkConfigMap = await supabase.getAppSettingsByPrefix(AFK_CONFIG_PREFIX);
        activeAccounts = activeAccounts.filter((acc) => {
            const cfg = afkConfigMap[`${AFK_CONFIG_PREFIX}${acc.id}`];
            return Boolean(cfg && typeof cfg === "object" && cfg.enabled === true);
        });
    }

    return activeAccounts.map((acc) => ({
        id: String(acc.id),
        target_id: String(acc.id),
        label: formatMatrixLabel(acc)
    }));
}

function writeGitHubOutputs(accounts) {
    const list = Array.isArray(accounts) ? accounts : [];
    const hasAccounts = list.length > 0;
    const json = JSON.stringify(list);

    const outPath = process.env.GITHUB_OUTPUT;
    if (outPath) {
        fs.appendFileSync(outPath, `has_accounts=${hasAccounts ? "true" : "false"}\n`);
        fs.appendFileSync(outPath, `accounts=${json}\n`);
    }
    return { hasAccounts, json };
}

async function main() {
    const accounts = await resolveMatrixAccounts({
        mode: process.env.RUN_MODE || "normal",
        ownerId: process.env.OWNER_ID || "",
        targetAccountId: process.env.TARGET_ACCOUNT_ID || "",
        gameUser: process.env.GAME_USER || ""
    });

    const { hasAccounts, json } = writeGitHubOutputs(accounts);
    if (!hasAccounts) {
        console.log("[MATRIX] Không có tài khoản nào đủ điều kiện chạy -> Bỏ qua job chạy chính.");
    } else {
        console.log(`[MATRIX] Tìm thấy ${accounts.length} tài khoản -> Chạy song song độc lập:`);
        for (const a of accounts) {
            console.log(`   - ${a.label} (id=${a.id})`);
        }
    }
    if (!process.env.GITHUB_OUTPUT) {
        console.log(`[MATRIX-JSON] ${json}`);
    }
}

if (require.main === module) {
    main().catch((err) => {
        console.error("[MATRIX-ERR]", err);
        process.exit(1);
    });
}

module.exports = {
    formatMatrixLabel,
    resolveMatrixAccounts,
    writeGitHubOutputs
};
