/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Logger } from "@utils/Logger";
import type { PluginNative } from "@utils/types";
import { findByCodeLazy, findLazy } from "@webpack";
import { FluxDispatcher, RestAPI, showToast, SnowflakeUtils, UserStore } from "@webpack/common";

import {
    clampFloat,
    formatDurationClock,
    getActiveUserStreamKey,
    getQuestAccessSuspensionDate,
    getQuestStoredProgress,
    getQuestTarget,
    injectDesktopVideoQuestTasks,
    isQuestEnrollable,
    isVideoTaskType,
    normalizeQuestName,
    type Quest,
    type QuestRunnerKind,
    QuestStore,
    type QuestTargetBounds,
    QuestTargetedContent,
    type QuestTask,
    QuestTaskType,
    type QuestUserStatus,
    randomBetween,
    randomIntBetween,
    refreshQuest,
    selectQuestTask,
} from "./helpers";
import { settings } from "./settings";

export const logger = new Logger("QuestCompleter");

interface QuestEnrollmentMetadata {
    questContent: number;
    questContentCTA: string;
    sourceQuestContent: number;
    questContentPosition?: number;
    questContentRowIndex?: number;
}

interface QuestCTAConstants {
    START_QUEST: string;
    ACCEPT_QUEST: string;
}

interface QuestEnrollResponse {
    type: string;
    error?: unknown;
}

interface HeartbeatPayload {
    questId: string;
    streamKey?: string;
    applicationId?: string;
    terminal?: boolean;
}

interface ProxyTicketObject {
    prefetched?: boolean;
    ticket?: string;
}

type HeartbeatDispatchResult =
    | { type: "success"; userStatus: QuestUserStatus | null; }
    | { type: "failure"; error: unknown; }
    | { type: "timeout"; };

interface HeartbeatWaiter {
    promise: Promise<HeartbeatDispatchResult>;
    cancel: () => void;
}

export interface QuestButtonAnalyticsArgs {
    analyticsCtxQuestContent?: number;
    analyticsCtxSourceQuestContent?: number;
    analyticsCtxQuestContentPosition?: number;
    analyticsCtxQuestContentRowIndex?: number;
}

export interface QuestButtonPropsArgs extends QuestButtonAnalyticsArgs {
    quest: Quest;
    preClickCallback?: () => void;
}

export interface QuestButtonPatchProps {
    icon: undefined;
    text: string;
    onClick: () => void;
}

export interface ActiveRunnerEntry {
    questId: string;
    questName: string;
    task: QuestTask;
    kind: QuestRunnerKind;
    streamKey?: string;
    status: "queued" | "running";
    progress: number;
    target: QuestTargetBounds;
    abortController: AbortController;
}

export const fetchAndDispatchQuests = findByCodeLazy('type:"QUESTS_FETCH_CURRENT_QUESTS_BEGIN"') as (() => Promise<void>) | undefined;

const reportVideoProgress = findByCodeLazy(".QUESTS_VIDEO_PROGRESS(") as ((questId: string, progress: number) => Promise<void>) | undefined;
const sendHeartbeat = findByCodeLazy(".QUESTS_HEARTBEAT(") as ((options: HeartbeatPayload) => Promise<void>) | undefined;
const getApplicationProxyTicket = findByCodeLazy(".expiresAt>", ".ticket;") as ((applicationId: string, channelId?: string) => Promise<ProxyTicketObject | string>) | undefined;
const enrollInQuestNative = findByCodeLazy('type:"QUESTS_ENROLL_BEGIN",') as ((questId: string, options: QuestEnrollmentMetadata) => Promise<QuestEnrollResponse>) | undefined;
const sortQuestsNative = findByCodeLazy("sortMethod:", "isRenewableEndDateSortEnabled") as ((quests: Quest[], options: { sortMethod: string; filters: unknown[]; }) => Quest[]) | undefined;
const QuestCTA = findLazy(m => Boolean(m?.START_QUEST && m?.ACCEPT_QUEST)) as QuestCTAConstants | undefined;

const Native = VencordNative?.pluginHelpers?.QuestCompleter as PluginNative<typeof import("./native")> | undefined;

let videoStackPatched = false;
let heartbeatStackPatched = false;
let warnedMissingStackPatch = false;
let warnedSuspendedUntil = 0;
let accountGeneration = 0;

const activeRunners = new Map<string, ActiveRunnerEntry>();
const manuallyStoppedQuests = new Set<string>();
const notifiedCompletedQuests = new Set<string>();
const activeAchievementLocks = new Set<string>();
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

const LAZY_GET_SYM = Symbol.for("vencord.lazy.get");

function touchLazyModule(lazyFn: unknown): void {
    if (typeof lazyFn !== "function") {
        return;
    }
    const getter: unknown = Reflect.get(lazyFn, LAZY_GET_SYM);
    if (typeof getter === "function") {
        getter.call(lazyFn);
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

export function bumpAccountGeneration(): void {
    accountGeneration++;
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
        return Promise.reject(new Error("Aborted"));
    }

    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
        }, ms);

        function onAbort() {
            clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
            reject(new Error("Aborted"));
        }

        signal?.addEventListener("abort", onAbort, { once: true });
    });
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

function waitForHeartbeatResult(questId: string, timeoutMs: number): HeartbeatWaiter {
    let settled = false;
    let cleanup = () => {};

    const promise = new Promise<HeartbeatDispatchResult>(resolve => {
        const successEvent = "QUESTS_SEND_HEARTBEAT_SUCCESS";
        const failureEvent = "QUESTS_SEND_HEARTBEAT_FAILURE";

        const timer = setTimeout(() => {
            cleanup();
            resolve({ type: "timeout" });
        }, timeoutMs);

        cleanup = () => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timer);
            FluxDispatcher.unsubscribe(successEvent, onSuccess);
            FluxDispatcher.unsubscribe(failureEvent, onFailure);
        };

        function onSuccess(payload: { questId?: string; userStatus?: QuestUserStatus; }) {
            if (payload.questId !== questId) {
                return;
            }
            cleanup();
            resolve({ type: "success", userStatus: payload.userStatus ?? null });
        }

        function onFailure(payload: { questId?: string; error?: unknown; }) {
            if (payload.questId !== questId) {
                return;
            }
            cleanup();
            resolve({ type: "failure", error: payload.error });
        }

        FluxDispatcher.subscribe(successEvent, onSuccess);
        FluxDispatcher.subscribe(failureEvent, onFailure);
    });

    return { promise, cancel: cleanup };
}

function extractProgressFromUserStatus(userStatus: QuestUserStatus | null, task: QuestTask): number | null {
    if (!userStatus?.progress) {
        return null;
    }

    const direct = userStatus.progress[task.type]?.value;
    if (typeof direct === "number") {
        return direct;
    }

    let highest: number | null = null;
    for (const entry of Object.values(userStatus.progress)) {
        if (entry && typeof entry.value === "number") {
            highest = highest === null ? entry.value : Math.max(highest, entry.value);
        }
    }

    return highest;
}

async function sendSinglePlayHeartbeat(
    quest: Quest,
    entry: ActiveRunnerEntry,
    applicationId: string,
    streamKey: string | undefined,
    terminal: boolean,
): Promise<{ progress: number | null; completed: boolean; }> {
    if (!sendHeartbeat) {
        return { progress: null, completed: false };
    }

    const maxAttempts = terminal ? 2 : 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        if (entry.abortController.signal.aborted && !terminal) {
            return { progress: null, completed: false };
        }

        const waiter = waitForHeartbeatResult(quest.id, 12_000);
        try {
            await sendHeartbeat({
                questId: quest.id,
                streamKey,
                applicationId,
                terminal,
            });

            const res = await waiter.promise;
            if (res.type === "success") {
                const fresh = refreshQuest(quest);
                const progress = extractProgressFromUserStatus(res.userStatus, entry.task)
                    ?? getQuestStoredProgress(fresh, entry.task);
                const completed = Boolean(res.userStatus?.completedAt || fresh.userStatus?.completedAt);

                if (!terminal) {
                    entry.progress = Math.max(entry.progress, progress);
                }
                return { progress, completed };
            }

            if (settings.plain.debugMode) {
                logger.warn(`Heartbeat ${res.type} for ${entry.questName} (attempt ${attempt}/${maxAttempts})`);
            }
        } catch (err) {
            waiter.cancel();
            if (settings.plain.debugMode) {
                logger.warn(`Heartbeat error for ${entry.questName} (attempt ${attempt}/${maxAttempts})`, err);
            }
        }

        if (attempt < maxAttempts && !entry.abortController.signal.aborted) {
            await abortableSleep(2500, entry.abortController.signal);
        }
    }

    return { progress: null, completed: false };
}

async function reportSingleVideoProgress(
    questId: string,
    timestamp: number,
    signal: AbortSignal,
    maxAttempts: number = 2,
): Promise<boolean> {
    if (!reportVideoProgress) {
        return false;
    }

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
            await reportVideoProgress(questId, timestamp);
            return true;
        } catch (err) {
            if (settings.plain.debugMode) {
                logger.warn(`Video progress failed at ${timestamp}s (attempt ${attempt}/${maxAttempts})`, err);
            }
            if (attempt < maxAttempts) {
                await abortableSleep(2500, signal);
            }
        }
    }

    return false;
}

async function runVideoQuest(quest: Quest, entry: ActiveRunnerEntry): Promise<boolean> {
    const fresh = refreshQuest(quest);
    const enrolledAtStr = fresh.userStatus?.enrolledAt;
    if (!enrolledAtStr) {
        return false;
    }

    const enrolledAtMs = new Date(enrolledAtStr).getTime();
    const { raw: reportTarget, adjusted: completionTarget } = entry.target;
    const storedProgress = getQuestStoredProgress(fresh, entry.task);

    const initialProgress = settings.plain.completeVideoQuestsQuicker && Number.isFinite(enrolledAtMs)
        ? clampFloat(Math.max(storedProgress, Math.max(1, (Date.now() - enrolledAtMs) / 1000)))
        : Math.max(0, storedProgress);

    let displayedProgress = clampFloat(Math.min(completionTarget, initialProgress));
    let reportedProgress = clampFloat(Math.min(reportTarget, initialProgress));
    let maxReportedFloor = Math.floor(reportedProgress);
    entry.progress = displayedProgress;
    triggerRerender();

    const remainingTime = Math.max(0, completionTarget - displayedProgress);
    const remainingReport = Math.max(0, reportTarget - reportedProgress);
    const playbackRate = remainingTime > 0 ? remainingReport / remainingTime : 1;

    if (remainingTime <= 0) {
        const ok = await reportSingleVideoProgress(
            fresh.id,
            Math.min(reportTarget, Math.max(maxReportedFloor, reportTarget)),
            entry.abortController.signal,
            3,
        );
        if (ok) {
            entry.progress = completionTarget;
        }
        return ok;
    }

    let nextReportAt = clampFloat(reportedProgress + randomBetween(6.2, 8.6));
    if (reportedProgress > 0) {
        const ok = await reportSingleVideoProgress(
            fresh.id,
            clampFloat(Math.min(reportTarget, reportedProgress)),
            entry.abortController.signal,
            3,
        );
        if (!ok) {
            return false;
        }
    }

    let lastTick = performance.now();
    while (displayedProgress < completionTarget && !entry.abortController.signal.aborted) {
        await abortableSleep(250, entry.abortController.signal);

        const latestQuest = refreshQuest(fresh);
        if (latestQuest.userStatus?.completedAt) {
            entry.progress = completionTarget;
            return true;
        }

        const now = performance.now();
        const deltaSec = clampFloat((now - lastTick) / 1000);
        lastTick = now;

        displayedProgress = clampFloat(Math.min(completionTarget, displayedProgress + deltaSec));
        reportedProgress = clampFloat(Math.min(reportTarget, reportedProgress + deltaSec * playbackRate));
        maxReportedFloor = Math.max(maxReportedFloor, Math.floor(reportedProgress));
        entry.progress = displayedProgress;

        if (reportedProgress >= nextReportAt && displayedProgress < completionTarget) {
            const jitteredTimestamp = clampFloat(
                Math.min(reportTarget, nextReportAt + randomBetween(0, Math.max(0, reportedProgress - nextReportAt))),
            );
            const ok = await reportSingleVideoProgress(fresh.id, jitteredTimestamp, entry.abortController.signal, 2);
            if (!ok) {
                return false;
            }
            nextReportAt = clampFloat(jitteredTimestamp + randomBetween(6.2, 8.6));
        }
    }

    if (entry.abortController.signal.aborted) {
        return false;
    }

    const finalTimestamp = settings.plain.completeVideoQuestsQuicker
        ? Math.min(reportTarget, Math.max(maxReportedFloor, Math.floor(reportedProgress)))
        : reportTarget;

    const ok = await reportSingleVideoProgress(fresh.id, finalTimestamp, entry.abortController.signal, 3);
    if (ok) {
        entry.progress = completionTarget;
    }
    return ok;
}

async function runPlayQuest(quest: Quest, entry: ActiveRunnerEntry): Promise<boolean> {
    const fresh = refreshQuest(quest);
    const appId = entry.task.applications?.[0]?.id ?? fresh.config?.application?.id;
    if (!appId) {
        return false;
    }

    const targetSec = entry.target.adjusted;
    entry.progress = getQuestStoredProgress(fresh, entry.task);
    triggerRerender();

    const progressTicker = setInterval(() => {
        if (entry.abortController.signal.aborted) {
            return;
        }
        entry.progress = Math.min(targetSec, entry.progress + 1);
    }, 1000);

    try {
        const resolveStreamKey = () => entry.task.type === QuestTaskType.STREAM_ON_DESKTOP
            ? getActiveUserStreamKey()
            : entry.streamKey;

        let initialStreamKey = resolveStreamKey();
        if (entry.task.type === QuestTaskType.STREAM_ON_DESKTOP && !initialStreamKey) {
            return false;
        }

        let beat = await sendSinglePlayHeartbeat(fresh, entry, appId, initialStreamKey, false);
        if (beat.progress === null) {
            return false;
        }

        while (!entry.abortController.signal.aborted) {
            if (beat.completed || beat.progress >= targetSec) {
                await sendSinglePlayHeartbeat(refreshQuest(fresh), entry, appId, resolveStreamKey(), true);
                entry.progress = targetSec;
                return true;
            }

            const remainingMs = Math.max(0, (targetSec - beat.progress) * 1000);
            const waitMs = remainingMs <= 59_000
                ? remainingMs + randomIntBetween(1200, 2600)
                : randomIntBetween(57_500, 60_500);

            await abortableSleep(waitMs, entry.abortController.signal);

            initialStreamKey = resolveStreamKey();
            if (entry.task.type === QuestTaskType.STREAM_ON_DESKTOP && !initialStreamKey) {
                return false;
            }

            beat = await sendSinglePlayHeartbeat(refreshQuest(fresh), entry, appId, initialStreamKey, false);
            if (beat.progress === null) {
                return false;
            }
        }

        return false;
    } finally {
        clearInterval(progressTicker);
    }
}

async function getExistingOAuthGrantId(appId: string): Promise<string | null> {
    const response = await RestAPI.get({ url: "/oauth2/tokens" });
    const grants: unknown = response.body;
    if (!Array.isArray(grants)) {
        return null;
    }

    for (const item of grants) {
        if (item && typeof item === "object") {
            const grant = item as { id?: unknown; application?: { id?: unknown; }; };
            if (typeof grant.id === "string" && grant.application?.id === appId) {
                return grant.id;
            }
        }
    }

    return null;
}

async function fetchActivityProxyTicket(appId: string): Promise<string | undefined> {
    if (!getApplicationProxyTicket) {
        return undefined;
    }

    try {
        const res = await getApplicationProxyTicket(appId);
        if (typeof res === "string") {
            return res;
        }
        if (res && typeof res.ticket === "string") {
            return res.ticket;
        }
    } catch (err) {
        if (settings.plain.debugMode) {
            logger.warn(`Failed fetching proxy ticket for ${appId}`, err);
        }
    }

    return undefined;
}

async function runAchievementQuest(quest: Quest, entry: ActiveRunnerEntry): Promise<boolean> {
    const userId = getCurrentUserId();
    const sessionValid = createEnrollmentSessionGuard();
    const appId = entry.task.applications?.[0]?.id ?? quest.config?.application?.id;

    if (!userId || !appId || !SnowflakeUtils.isProbablyAValidSnowflake(appId) || !Native?.complete) {
        return false;
    }

    const lockKey = `${userId}:${appId}`;
    while (activeAchievementLocks.has(lockKey) && sessionValid() && !entry.abortController.signal.aborted) {
        await abortableSleep(300, entry.abortController.signal);
    }

    if (!sessionValid() || entry.abortController.signal.aborted) {
        return false;
    }

    const fresh = refreshQuest(quest);
    if (fresh.userStatus?.completedAt) {
        return true;
    }

    activeAchievementLocks.add(lockKey);
    let hadExistingGrant = true;
    let createdNewGrant = false;

    try {
        hadExistingGrant = (await getExistingOAuthGrantId(appId)) !== null;
        if (!sessionValid() || entry.abortController.signal.aborted) {
            return false;
        }

        const query = new URLSearchParams({
            client_id: appId,
            response_type: "code",
            scope: "identify applications.entitlements",
            state: "",
        });
        const authRes = await RestAPI.post({
            url: `/oauth2/authorize?${query.toString()}`,
            body: { authorize: true },
        });

        const bodyObj = authRes?.body as { location?: unknown; } | undefined;
        const location = typeof bodyObj?.location === "string" ? bodyObj.location : null;
        const authCode = location ? new URL(location).searchParams.get("code") : null;
        createdNewGrant = Boolean(authCode);

        if (!authCode || !sessionValid() || entry.abortController.signal.aborted) {
            return false;
        }

        const proxyTicket = await fetchActivityProxyTicket(appId);
        if (!sessionValid() || entry.abortController.signal.aborted) {
            return false;
        }

        const instanceId = crypto.randomUUID();
        const result = await Native.complete(appId, authCode, entry.target.adjusted, fresh.id, proxyTicket, instanceId);

        if (result.success) {
            entry.progress = entry.target.adjusted;
            return true;
        }

        if (settings.plain.debugMode) {
            logger.warn(`Achievement completion failed for ${entry.questName}: ${result.error}`);
        }
        return false;
    } catch (err) {
        if (settings.plain.debugMode) {
            logger.error(`Achievement runner threw for ${entry.questName}`, err);
        }
        return false;
    } finally {
        try {
            if (createdNewGrant && !hadExistingGrant && sessionValid()) {
                const grantId = await getExistingOAuthGrantId(appId);
                if (grantId && sessionValid()) {
                    await RestAPI.del({ url: `/oauth2/tokens/${encodeURIComponent(grantId)}` });
                    if (settings.plain.debugMode) {
                        logger.debug(`Revoked temporary OAuth grant for ${appId}`);
                    }
                }
            }
        } catch (cleanupErr) {
            if (settings.plain.debugMode) {
                logger.warn(`Failed revoking temporary OAuth grant for ${appId}`, cleanupErr);
            }
        } finally {
            activeAchievementLocks.delete(lockKey);
        }
    }
}

async function executeRunnerEntry(quest: Quest, entry: ActiveRunnerEntry, initialJitterMs: number): Promise<void> {
    entry.status = "running";
    ensureUiTicker();
    triggerRerender();

    try {
        if (initialJitterMs > 0) {
            await abortableSleep(initialJitterMs, entry.abortController.signal);
        }

        const fresh = refreshQuest(quest);
        if (!fresh.userStatus?.enrolledAt || fresh.userStatus?.completedAt) {
            return;
        }

        logger.info(`Starting ${entry.kind} runner for ${entry.questName} (${entry.task.type})`);

        let succeeded = false;
        if (entry.kind === "watch") {
            succeeded = await runVideoQuest(fresh, entry);
        } else if (entry.kind === "achievement") {
            succeeded = await runAchievementQuest(fresh, entry);
        } else {
            succeeded = await runPlayQuest(fresh, entry);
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

            if (!settings.plain.parallelExecution) {
                drainSequentialQueue(true);
            }
        }
    }
}

function drainSequentialQueue(stagger: boolean): void {
    if (settings.plain.parallelExecution) {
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

    if (!settings.plain.parallelExecution) {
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

export function getActiveRunner(questId: string): Readonly<ActiveRunnerEntry> | undefined {
    return activeRunners.get(questId);
}

export function getAllActiveRunners(): readonly Readonly<ActiveRunnerEntry>[] {
    return Array.from(activeRunners.values());
}

function getQuestExpiryTimestamp(quest: Quest): number {
    const ts = new Date(quest.config.expiresAt).getTime();
    return Number.isFinite(ts) ? ts : Number.MAX_SAFE_INTEGER;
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

export function notifyIfNewlyCompleted(questId: string | undefined, completedAt: string | null | undefined, claimedAt: string | null | undefined): void {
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

    for (const questId of Array.from(activeRunners.keys())) {
        stopQuestRunner(questId, { manual: false, sendTerminal });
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
