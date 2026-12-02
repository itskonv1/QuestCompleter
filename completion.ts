/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { findByCodeLazy, findLazy } from "@webpack";
import { FluxDispatcher, showToast, UserStore } from "@webpack/common";

import {
    abortableSleep,
    formatDurationClock,
    getQuestAccessSuspensionDate,
    getQuestExpiryTimestamp,
    getQuestStoredProgress,
    getQuestTarget,
    injectDesktopVideoQuestTasks,
    isQuestEnrollable,
    isVideoTaskType,
    logger,
    normalizeQuestName,
    QuestStore,
    randomIntBetween,
    refreshQuest,
    selectQuestTask,
} from "./helpers";
import {
    reportVideoProgress,
    runAchievementQuest,
    runPlayQuest,
    runVideoQuest,
    sendHeartbeat,
    sendSinglePlayHeartbeat,
} from "./runners";
import { type ReactiveSettingKey, settings } from "./settings";
import {
    type ActiveRunnerEntry,
    type Quest,
    type QuestButtonAnalyticsArgs,
    type QuestButtonPatchProps,
    type QuestButtonPropsArgs,
    type QuestEnrollmentMetadata,
    type QuestRunnerKind,
    QuestTargetedContent,
    QuestTaskType,
} from "./types";

interface QuestCTAConstants {
    START_QUEST: string;
    ACCEPT_QUEST: string;
}

interface QuestEnrollResponse {
    type: string;
    error?: unknown;
}

export const fetchAndDispatchQuests = findByCodeLazy('type:"QUESTS_FETCH_CURRENT_QUESTS_BEGIN"') as (() => Promise<void>) | undefined;
const enrollInQuestNative = findByCodeLazy('type:"QUESTS_ENROLL_BEGIN",') as ((questId: string, options: QuestEnrollmentMetadata) => Promise<QuestEnrollResponse>) | undefined;
const sortQuestsNative = findByCodeLazy("sortMethod:", "isRenewableEndDateSortEnabled") as ((quests: Quest[], options: { sortMethod: string; filters: unknown[]; }) => Quest[]) | undefined;
const QuestCTA = findLazy(m => Boolean(m?.START_QUEST && m?.ACCEPT_QUEST)) as QuestCTAConstants | undefined;

const LAZY_GET_SYM = Symbol.for("vencord.lazy.get");

let videoStackPatched = false;
let heartbeatStackPatched = false;
let warnedMissingStackPatch = false;
let warnedSuspendedUntil = 0;
let accountGeneration = 0;
let suppressQueueDrain = false;

const activeRunners = new Map<string, ActiveRunnerEntry>();
const manuallyStoppedQuests = new Set<string>();
const notifiedCompletedQuests = new Set<string>();
const rerenderListeners = new Set<() => void>();

let enrollmentLoopAbort: AbortController | null = null;
let enrollmentLoopRunning = false;
let enrollmentPendingSync = false;
let sequentialStaggerTimeout: ReturnType<typeof setTimeout> | null = null;
let uiTickerInterval: ReturnType<typeof setInterval> | null = null;
let autoFetchTimeout: ReturnType<typeof setTimeout> | null = null;

export function markVideoStackPatch(): void {
    videoStackPatched = true;
}

export function markHeartbeatStackPatch(): void {
    heartbeatStackPatched = true;
}

function touchLazyModule(lazyFn: unknown): void {
    if (typeof lazyFn !== "function") {
        return;
    }

    try {
        const getter: unknown = Reflect.get(lazyFn, LAZY_GET_SYM);
        if (typeof getter === "function") {
            getter.call(lazyFn);
        }
    } catch (err) {
        if (settings.plain.debugMode) {
            logger.debug("Deferred lazy module touch until webpack is ready", err);
        }
    }
}

export function getStackPatchHealth(): { video: boolean; heartbeat: boolean; ready: boolean; } {
    if (!videoStackPatched) {
        touchLazyModule(reportVideoProgress);
    }
    if (!heartbeatStackPatched) {
        touchLazyModule(sendHeartbeat);
    }

    return {
        video: videoStackPatched,
        heartbeat: heartbeatStackPatched,
        ready: videoStackPatched && heartbeatStackPatched,
    };
}

export function subscribeRerender(listener: () => void): () => void {
    rerenderListeners.add(listener);
    return () => {
        rerenderListeners.delete(listener);
    };
}

export function triggerRerender(): void {
    for (const listener of rerenderListeners) {
        listener();
    }
}

function ensureUiTicker(): void {
    if (activeRunners.size === 0) {
        if (uiTickerInterval !== null) {
            clearInterval(uiTickerInterval);
            uiTickerInterval = null;
        }
        return;
    }

    if (uiTickerInterval !== null) {
        return;
    }

    uiTickerInterval = setInterval(() => {
        if (activeRunners.size === 0) {
            if (uiTickerInterval !== null) {
                clearInterval(uiTickerInterval);
                uiTickerInterval = null;
            }
            return;
        }
        triggerRerender();
    }, 1000);
}

export function getCurrentUserId(): string | null {
    return UserStore?.getCurrentUser?.()?.id ?? null;
}

export function createEnrollmentSessionGuard(): () => boolean {
    const userId = getCurrentUserId();
    const generation = accountGeneration;
    return () => userId !== null && getCurrentUserId() === userId && accountGeneration === generation;
}

export function resetAccountSessionState(): void {
    accountGeneration++;
    warnedSuspendedUntil = 0;
    manuallyStoppedQuests.clear();
    notifiedCompletedQuests.clear();
}

export function clearManualStops(): void {
    manuallyStoppedQuests.clear();
}

function resolveQuestCTA(quest: Quest): string {
    const tasks = quest.config?.taskConfigV2?.tasks ?? quest.config?.taskConfig?.tasks;
    const primaryType = tasks?.[QuestTaskType.WATCH_VIDEO]?.type ?? Object.values(tasks ?? {})[0]?.type;
    const isStart = primaryType === QuestTaskType.ACHIEVEMENT_IN_ACTIVITY
        || primaryType === QuestTaskType.PLAY_ACTIVITY
        || primaryType === QuestTaskType.WATCH_VIDEO;

    if (QuestCTA) {
        return isStart ? QuestCTA.START_QUEST : QuestCTA.ACCEPT_QUEST;
    }

    return isStart ? "START_QUEST" : "ACCEPT_QUEST";
}

function buildEnrollmentMetadata(quest: Quest, analytics: QuestButtonAnalyticsArgs = {}): QuestEnrollmentMetadata {
    const questContent = analytics.analyticsCtxQuestContent ?? QuestTargetedContent.QUEST_HOME_DESKTOP;
    let position = analytics.analyticsCtxQuestContentPosition;
    let rowIndex = analytics.analyticsCtxQuestContentRowIndex;

    if (questContent === QuestTargetedContent.QUEST_HOME_DESKTOP && (position === undefined || rowIndex === undefined)) {
        try {
            if (position === undefined && sortQuestsNative && QuestStore?.quests instanceof Map) {
                const ordered = sortQuestsNative(Array.from(QuestStore.quests.values()), {
                    sortMethod: "suggested",
                    filters: [],
                });
                const idx = ordered.findIndex(item => item.id === quest.id);
                if (idx !== -1) {
                    position = idx;
                }
            }
            if (position !== undefined && rowIndex === undefined) {
                rowIndex = Math.floor(position / 3);
            }
        } catch (err) {
            if (settings.plain.debugMode) {
                logger.debug("Failed computing quest grid position", err);
            }
        }
    }

    return {
        questContent,
        questContentCTA: resolveQuestCTA(quest),
        sourceQuestContent: analytics.analyticsCtxSourceQuestContent ?? questContent,
        questContentPosition: position,
        questContentRowIndex: rowIndex,
    };
}

function extractRetryAfterSeconds(error: unknown): number | null {
    if (typeof error !== "object" || error === null) {
        return null;
    }

    const record = error as {
        status?: unknown;
        retry_after?: unknown;
        retryAfter?: unknown;
        body?: { retry_after?: unknown; retryAfter?: unknown; };
    };
    const candidate = record.body?.retry_after ?? record.body?.retryAfter ?? record.retry_after ?? record.retryAfter;

    if (typeof candidate === "number" && Number.isFinite(candidate) && candidate > 0) {
        return candidate;
    }

    if (record.status === 429) {
        return 30;
    }

    return null;
}

function getRateLimitRemainingMs(userId: string): number {
    const storeBlock = QuestStore?.questEnrollmentBlockedUntil;
    const storeUntilMs = storeBlock ? new Date(storeBlock).getTime() : 0;
    const savedUntilMs = settings.plain.rateLimitBlockedUntil?.[userId] ?? 0;
    const blockedUntil = Math.max(
        Number.isFinite(storeUntilMs) ? storeUntilMs : 0,
        Number.isFinite(savedUntilMs) ? savedUntilMs : 0,
    );

    return Math.max(0, blockedUntil - Date.now());
}

function recordRateLimitCooldown(userId: string, retryAfterSec: number): void {
    const until = Date.now() + Math.ceil(retryAfterSec * 1000) + 1000;
    const existing = settings.plain.rateLimitBlockedUntil ?? {};
    settings.store.rateLimitBlockedUntil = {
        ...existing,
        [userId]: Math.max(existing[userId] ?? 0, until),
    };
}

function checkProtectionForKind(kind: QuestRunnerKind, notifyUser: boolean): boolean {
    if (kind === "achievement") {
        return true;
    }

    const health = getStackPatchHealth();
    const ok = kind === "watch" ? health.video : health.heartbeat;
    if (ok) {
        return true;
    }

    if (notifyUser && !warnedMissingStackPatch) {
        warnedMissingStackPatch = true;
        showToast({
            text: "Restart Discord to activate QuestCompleter stack protection.",
            variant: "critical",
        });
        logger.warn("Blocked quest execution because stack trace patch is not active yet", health);
    }

    return false;
}

function checkSuspensionGuard(): boolean {
    const suspendedUntil = getQuestAccessSuspensionDate();
    if (!suspendedUntil) {
        return true;
    }

    const ts = suspendedUntil.getTime();
    if (warnedSuspendedUntil !== ts) {
        warnedSuspendedUntil = ts;
        logger.warn(`Quest access on this account is suspended until ${suspendedUntil.toLocaleString()}. Standing down.`);
    }

    return false;
}

export async function enrollSingleQuest(quest: Quest, analytics: QuestButtonAnalyticsArgs = {}): Promise<boolean> {
    if (!checkSuspensionGuard()) {
        return false;
    }

    const userId = getCurrentUserId();
    if (!userId || !enrollInQuestNative) {
        return false;
    }

    const fresh = refreshQuest(quest);
    if (fresh.userStatus?.enrolledAt) {
        return true;
    }

    if (!isQuestEnrollable(fresh) || QuestStore?.isEnrolling?.(fresh.id)) {
        return false;
    }

    const cooldownMs = getRateLimitRemainingMs(userId);
    if (cooldownMs > 0) {
        if (settings.plain.debugMode) {
            logger.debug(`Skipping enrollment during rate limit cooldown (${Math.ceil(cooldownMs / 1000)}s left)`);
        }
        return false;
    }

    const sessionValid = createEnrollmentSessionGuard();
    const questName = normalizeQuestName(fresh);

    try {
        const res = await enrollInQuestNative(fresh.id, buildEnrollmentMetadata(fresh, analytics));
        await new Promise<void>(resolve => FluxDispatcher.wait(resolve));

        if (!sessionValid()) {
            return false;
        }

        const updated = refreshQuest(fresh);
        if (updated.userStatus?.enrolledAt) {
            if (settings.plain.showNotifications) {
                showToast({ text: `Enrolled in ${questName}.` });
            }
            logger.info(`Enrolled in quest: ${questName} (${fresh.id})`);
            return true;
        }

        const retryAfter = extractRetryAfterSeconds(res.error);
        if (retryAfter !== null) {
            recordRateLimitCooldown(userId, retryAfter);
            logger.warn(`Rate limited while enrolling ${questName}. Backing off for ${retryAfter}s.`);
        } else if (settings.plain.debugMode) {
            logger.warn(`Enrollment did not complete for ${questName}`, res);
        }
    } catch (err) {
        const retryAfter = extractRetryAfterSeconds(err);
        if (retryAfter !== null) {
            recordRateLimitCooldown(userId, retryAfter);
        }
        if (settings.plain.debugMode) {
            logger.error(`Enrollment threw for ${questName}`, err);
        }
    }

    return false;
}

async function executeRunnerEntry(quest: Quest, entry: ActiveRunnerEntry, initialJitterMs: number): Promise<void> {
    entry.status = "running";
    ensureUiTicker();
    triggerRerender();

    const userId = getCurrentUserId();
    const sessionValid = createEnrollmentSessionGuard();

    try {
        if (initialJitterMs > 0) {
            await abortableSleep(initialJitterMs, entry.abortController.signal);
        }

        const fresh = refreshQuest(quest);
        if (!fresh.userStatus?.enrolledAt || fresh.userStatus?.completedAt || !userId || !sessionValid()) {
            return;
        }

        logger.info(`Starting ${entry.kind} runner for ${entry.questName} (${entry.task.type})`);

        let succeeded = false;
        if (entry.kind === "watch") {
            succeeded = await runVideoQuest(fresh, entry, triggerRerender);
        } else if (entry.kind === "achievement") {
            succeeded = await runAchievementQuest(fresh, entry, userId, sessionValid);
        } else {
            succeeded = await runPlayQuest(fresh, entry, triggerRerender);
        }

        if (succeeded && !entry.abortController.signal.aborted) {
            logger.info(`Finished runner for ${entry.questName}`);
        }
    } catch (err) {
        if (!entry.abortController.signal.aborted && settings.plain.debugMode) {
            logger.error(`Runner error for ${entry.questName}`, err);
        }
    } finally {
        if (activeRunners.get(entry.questId) === entry) {
            activeRunners.delete(entry.questId);
            ensureUiTicker();
            triggerRerender();

            if (!suppressQueueDrain && !settings.plain.parallelExecution) {
                drainSequentialQueue(true);
            }
        }
    }
}

function drainSequentialQueue(stagger: boolean): void {
    if (suppressQueueDrain || settings.plain.parallelExecution) {
        return;
    }

    const anyRunning = Array.from(activeRunners.values()).some(r => r.status === "running");
    if (anyRunning || sequentialStaggerTimeout !== null) {
        return;
    }

    const next = Array.from(activeRunners.values()).find(r => r.status === "queued");
    if (!next) {
        return;
    }

    const quest = QuestStore?.getQuest?.(next.questId);
    if (!quest || quest.userStatus?.completedAt) {
        activeRunners.delete(next.questId);
        ensureUiTicker();
        drainSequentialQueue(false);
        return;
    }

    if (stagger) {
        const delayMs = randomIntBetween(8_000, 35_000);
        sequentialStaggerTimeout = setTimeout(() => {
            sequentialStaggerTimeout = null;
            drainSequentialQueue(false);
        }, delayMs);
        return;
    }

    void executeRunnerEntry(quest, next, 0);
}

function promoteQueuedRunnersToParallel(): void {
    if (sequentialStaggerTimeout !== null) {
        clearTimeout(sequentialStaggerTimeout);
        sequentialStaggerTimeout = null;
    }

    for (const entry of activeRunners.values()) {
        if (entry.status !== "queued") {
            continue;
        }
        const quest = QuestStore?.getQuest?.(entry.questId);
        if (quest && !quest.userStatus?.completedAt) {
            void executeRunnerEntry(quest, entry, randomIntBetween(900, 3800));
        }
    }
}

export function startQuestRunner(quest: Quest, options: { manual?: boolean; jitter?: boolean; } = {}): boolean {
    const fresh = refreshQuest(quest);
    if (!fresh.userStatus?.enrolledAt || fresh.userStatus?.completedAt) {
        return false;
    }

    if (!checkSuspensionGuard()) {
        return false;
    }

    const userId = getCurrentUserId();
    const stopKey = `${userId ?? "anon"}:${fresh.id}`;
    if (options.manual) {
        manuallyStoppedQuests.delete(stopKey);
    } else if (manuallyStoppedQuests.has(stopKey)) {
        return false;
    }

    if (activeRunners.has(fresh.id)) {
        return true;
    }

    const selected = selectQuestTask(fresh);
    if (!selected) {
        return false;
    }

    if (!checkProtectionForKind(selected.kind, Boolean(options.manual))) {
        return false;
    }

    const target = getQuestTarget(selected.task);
    const entry: ActiveRunnerEntry = {
        questId: fresh.id,
        questName: normalizeQuestName(fresh),
        task: selected.task,
        kind: selected.kind,
        streamKey: selected.streamKey,
        status: "queued",
        progress: getQuestStoredProgress(fresh, selected.task),
        target,
        abortController: new AbortController(),
    };

    activeRunners.set(fresh.id, entry);
    ensureUiTicker();
    triggerRerender();

    if (settings.plain.parallelExecution) {
        const jitterMs = options.jitter ? randomIntBetween(900, 3800) : 0;
        void executeRunnerEntry(fresh, entry, jitterMs);
    } else {
        drainSequentialQueue(false);
    }

    return true;
}

export function stopQuestRunner(questId: string, options: { manual?: boolean; sendTerminal?: boolean; } = {}): boolean {
    const userId = getCurrentUserId();
    if (options.manual && userId) {
        manuallyStoppedQuests.add(`${userId}:${questId}`);
    }

    const entry = activeRunners.get(questId);
    if (!entry) {
        return false;
    }

    entry.abortController.abort();
    activeRunners.delete(questId);

    if (options.sendTerminal && entry.kind === "play" && entry.status === "running") {
        const quest = QuestStore?.getQuest?.(questId);
        const appId = entry.task.applications?.[0]?.id ?? quest?.config?.application?.id;
        if (quest && appId) {
            void sendSinglePlayHeartbeat(quest, entry, appId, entry.streamKey, true);
        }
    }

    ensureUiTicker();
    triggerRerender();

    if (!suppressQueueDrain && !settings.plain.parallelExecution) {
        drainSequentialQueue(false);
    }

    return true;
}

export function stopRunnersForRunningGames(runningGameIds: readonly string[]): void {
    if (runningGameIds.length === 0) {
        return;
    }

    const runningSet = new Set(runningGameIds);
    for (const entry of Array.from(activeRunners.values())) {
        if (entry.kind === "play" && entry.task.applications?.some(app => runningSet.has(app.id))) {
            logger.info(`Yielding background runner for ${entry.questName} because real game is running`);
            stopQuestRunner(entry.questId, { manual: false, sendTerminal: false });
        }
    }
}

export function getAllActiveRunners(): readonly Readonly<ActiveRunnerEntry>[] {
    return Array.from(activeRunners.values());
}

async function runSyncPipeline(): Promise<void> {
    if (enrollmentLoopRunning) {
        enrollmentPendingSync = true;
        return;
    }

    const questsMap = QuestStore?.quests;
    if (!(questsMap instanceof Map) || !getCurrentUserId()) {
        return;
    }

    const allQuests = Array.from(questsMap.values());
    if (settings.plain.makeMobileVideoQuestsDesktopCompatible) {
        injectDesktopVideoQuestTasks(allQuests);
    }

    for (const [id, entry] of Array.from(activeRunners.entries())) {
        const live = QuestStore.getQuest(id);
        if (!live || live.userStatus?.completedAt || getQuestExpiryTimestamp(live) <= Date.now()) {
            entry.abortController.abort();
            activeRunners.delete(id);
        }
    }
    ensureUiTicker();

    if (!checkSuspensionGuard()) {
        triggerRerender();
        return;
    }

    if (settings.plain.autoComplete) {
        for (const quest of allQuests) {
            if (quest.userStatus?.enrolledAt && !quest.userStatus?.completedAt && isQuestEnrollable(quest)) {
                startQuestRunner(quest, { manual: false, jitter: true });
            }
        }
    }

    if (!settings.plain.autoStart) {
        triggerRerender();
        return;
    }

    const unenrolled = allQuests
        .filter(q => !q.userStatus?.enrolledAt && !q.userStatus?.completedAt && isQuestEnrollable(q))
        .sort((a, b) => getQuestExpiryTimestamp(a) - getQuestExpiryTimestamp(b));

    if (unenrolled.length === 0) {
        triggerRerender();
        return;
    }

    enrollmentLoopRunning = true;
    const controller = new AbortController();
    enrollmentLoopAbort = controller;

    try {
        for (let i = 0; i < unenrolled.length; i++) {
            if (controller.signal.aborted || !settings.plain.autoStart) {
                break;
            }

            const delayMs = i === 0 ? randomIntBetween(600, 1500) : randomIntBetween(1800, 4200);
            await abortableSleep(delayMs, controller.signal);

            const fresh = refreshQuest(unenrolled[i]);
            if (fresh.userStatus?.enrolledAt || fresh.userStatus?.completedAt || !isQuestEnrollable(fresh)) {
                continue;
            }

            const userId = getCurrentUserId();
            if (!userId) {
                break;
            }

            const cooldownMs = getRateLimitRemainingMs(userId);
            if (cooldownMs > 0) {
                await abortableSleep(Math.min(cooldownMs, 60_000), controller.signal);
            }

            const enrolled = await enrollSingleQuest(fresh);
            if (enrolled && settings.plain.autoComplete && !controller.signal.aborted) {
                startQuestRunner(refreshQuest(fresh), { manual: false, jitter: true });
            }
        }
    } catch (err) {
        if (!controller.signal.aborted && settings.plain.debugMode) {
            logger.debug("Enrollment pipeline interrupted", err);
        }
    } finally {
        if (enrollmentLoopAbort === controller) {
            enrollmentLoopAbort = null;
        }
        enrollmentLoopRunning = false;

        if (enrollmentPendingSync && !controller.signal.aborted) {
            enrollmentPendingSync = false;
            void runSyncPipeline();
        }
    }
}

export function syncAllQuests(): void {
    void runSyncPipeline();
}

export function handleSettingChange(key: ReactiveSettingKey): void {
    if (key === "autoFetchQuests") {
        if (settings.plain.autoFetchQuests) {
            startAutoFetchLoop();
        } else {
            stopAutoFetchLoop();
        }
        return;
    }

    if (key === "parallelExecution") {
        if (settings.plain.parallelExecution) {
            promoteQueuedRunnersToParallel();
        }
        triggerRerender();
        return;
    }

    if (key === "autoStart" && !settings.plain.autoStart && enrollmentLoopAbort) {
        enrollmentLoopAbort.abort();
        enrollmentLoopAbort = null;
    }

    syncAllQuests();
    triggerRerender();
}

export function startAutoFetchLoop(): void {
    stopAutoFetchLoop();
    if (!settings.plain.autoFetchQuests) {
        return;
    }

    const scheduleNext = () => {
        const delayMs = randomIntBetween(30 * 60 * 1000, 42 * 60 * 1000);
        autoFetchTimeout = setTimeout(async () => {
            autoFetchTimeout = null;
            if (!settings.plain.autoFetchQuests) {
                return;
            }
            if (getCurrentUserId() && checkSuspensionGuard()) {
                try {
                    await fetchAndDispatchQuests?.();
                } catch (err) {
                    if (settings.plain.debugMode) {
                        logger.warn("Background quest fetch failed", err);
                    }
                }
            }
            scheduleNext();
        }, delayMs);
    };

    scheduleNext();
}

export function stopAutoFetchLoop(): void {
    if (autoFetchTimeout !== null) {
        clearTimeout(autoFetchTimeout);
        autoFetchTimeout = null;
    }
}

export function notifyIfNewlyCompleted(
    questId: string | undefined,
    completedAt: string | null | undefined,
    claimedAt: string | null | undefined,
): void {
    if (!questId || !completedAt || claimedAt || notifiedCompletedQuests.has(questId)) {
        return;
    }

    const ageMs = Date.now() - new Date(completedAt).getTime();
    if (!Number.isFinite(ageMs) || ageMs > 15_000) {
        return;
    }

    const quest = QuestStore?.getQuest?.(questId);
    if (!quest) {
        return;
    }

    notifiedCompletedQuests.add(questId);
    if (settings.plain.showNotifications) {
        showToast({
            text: `Completed ${normalizeQuestName(quest)}. Ready to claim in Quests.`,
            variant: "success",
        });
    }
}

export function stopAllQuestActivity(sendTerminal: boolean = true): void {
    enrollmentPendingSync = false;
    if (enrollmentLoopAbort) {
        enrollmentLoopAbort.abort();
        enrollmentLoopAbort = null;
    }
    if (sequentialStaggerTimeout !== null) {
        clearTimeout(sequentialStaggerTimeout);
        sequentialStaggerTimeout = null;
    }
    stopAutoFetchLoop();

    suppressQueueDrain = true;
    try {
        for (const questId of Array.from(activeRunners.keys())) {
            stopQuestRunner(questId, { manual: false, sendTerminal });
        }
    } finally {
        suppressQueueDrain = false;
    }

    if (uiTickerInterval !== null) {
        clearInterval(uiTickerInterval);
        uiTickerInterval = null;
    }

    triggerRerender();
}

export function getQuestButtonLabelAndAction(args: QuestButtonPropsArgs): QuestButtonPatchProps | null {
    const fresh = refreshQuest(args.quest);
    if (fresh.userStatus?.completedAt) {
        return null;
    }

    const runner = activeRunners.get(fresh.id);
    const selected = selectQuestTask(fresh);
    if (!runner && !selected) {
        return null;
    }

    const task = runner?.task ?? selected?.task;
    const kind = runner?.kind ?? selected?.kind;
    if (!task || !kind) {
        return null;
    }

    if (!checkProtectionForKind(kind, false)) {
        return null;
    }

    const target = runner?.target ?? getQuestTarget(task);
    const enrolledAtStr = fresh.userStatus?.enrolledAt;
    const storedProgress = runner?.progress ?? getQuestStoredProgress(fresh, task);
    const elapsedBonus = !runner && enrolledAtStr && isVideoTaskType(task.type) && settings.plain.completeVideoQuestsQuicker
        ? Math.max(0, (Date.now() - new Date(enrolledAtStr).getTime()) / 1000)
        : 0;
    const currentProgress = Math.min(target.adjusted, Math.max(storedProgress, elapsedBonus));
    const remainingSec = Math.max(0, target.adjusted - currentProgress);
    const immediate = kind === "achievement" || remainingSec <= 1;

    if (runner?.status === "running") {
        const text = immediate ? "Completing..." : `Completing (${formatDurationClock(remainingSec)})`;
        return {
            icon: undefined,
            text,
            onClick: () => {
                stopQuestRunner(fresh.id, { manual: true, sendTerminal: true });
            },
        };
    }

    if (runner?.status === "queued") {
        return {
            icon: undefined,
            text: "Queued (Stop)",
            onClick: () => {
                stopQuestRunner(fresh.id, { manual: true, sendTerminal: false });
            },
        };
    }

    if (enrolledAtStr) {
        const labelPrefix = currentProgress >= 1 ? "Resume" : "Complete";
        const text = immediate ? "Complete Now" : `${labelPrefix} (${formatDurationClock(remainingSec)})`;
        return {
            icon: undefined,
            text,
            onClick: () => {
                startQuestRunner(fresh, { manual: true, jitter: false });
            },
        };
    }

    const text = immediate ? "Complete Now" : `Complete (${formatDurationClock(target.adjusted)})`;
    return {
        icon: undefined,
        text,
        onClick: async () => {
            args.preClickCallback?.();
            const enrolled = await enrollSingleQuest(fresh, args);
            if (enrolled) {
                startQuestRunner(refreshQuest(fresh), { manual: true, jitter: false });
            }
        },
    };
}

export function getQuestPanelProgressOverride(args: {
    quest?: Quest | null;
    percentCompleteText?: string;
}): { percentComplete: number; percentCompleteText?: string; } | null {
    if (!settings.plain.showProgressBar || !args.quest) {
        return null;
    }

    const fresh = refreshQuest(args.quest);
    const runner = activeRunners.get(fresh.id);
    const selected = runner ? null : selectQuestTask(fresh);
    const task = runner?.task ?? selected?.task;
    if (!task) {
        return null;
    }

    const targetSec = runner ? runner.target.adjusted : task.target;
    if (!targetSec || targetSec <= 0) {
        return null;
    }

    const progress = runner ? runner.progress : getQuestStoredProgress(fresh, task);
    const ratio = Math.min(1, Math.max(0, progress / targetSec));

    if (args.percentCompleteText !== undefined) {
        return {
            percentComplete: ratio,
            percentCompleteText: `${Math.floor(ratio * 100)}%`,
        };
    }

    return { percentComplete: ratio };
}

export function getQuestEmbedProgressOverride(quest: Quest | null | undefined): {
    completedRatio: number;
    completedRatioDisplay?: string;
} | null {
    const override = getQuestPanelProgressOverride({ quest, percentCompleteText: "0%" });
    if (!override) {
        return null;
    }

    return {
        completedRatio: override.percentComplete,
        completedRatioDisplay: override.percentCompleteText,
    };
}
