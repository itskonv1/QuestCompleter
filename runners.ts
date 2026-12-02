/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { PluginNative } from "@utils/types";
import { findByCodeLazy } from "@webpack";
import { FluxDispatcher, RestAPI, SnowflakeUtils } from "@webpack/common";

import {
    abortableSleep,
    clampFloat,
    getActiveUserStreamKey,
    getQuestStoredProgress,
    logger,
    randomBetween,
    randomIntBetween,
    refreshQuest,
} from "./helpers";
import { settings } from "./settings";
import {
    type ActiveRunnerEntry,
    type HeartbeatPayload,
    type ProxyTicketObject,
    type Quest,
    type QuestTask,
    QuestTaskType,
    type QuestUserStatus,
} from "./types";

type HeartbeatDispatchResult =
    | { type: "success"; userStatus: QuestUserStatus | null; }
    | { type: "failure"; error: unknown; }
    | { type: "timeout"; };

interface HeartbeatWaiter {
    promise: Promise<HeartbeatDispatchResult>;
    cancel: () => void;
}

export const reportVideoProgress = findByCodeLazy(".QUESTS_VIDEO_PROGRESS(") as ((questId: string, progress: number) => Promise<void>) | undefined;
export const sendHeartbeat = findByCodeLazy(".QUESTS_HEARTBEAT(") as ((options: HeartbeatPayload) => Promise<void>) | undefined;
const getApplicationProxyTicket = findByCodeLazy(".expiresAt>", ".ticket;") as ((applicationId: string, channelId?: string) => Promise<ProxyTicketObject | string>) | undefined;

const Native = VencordNative?.pluginHelpers?.QuestCompleter as PluginNative<typeof import("./native")> | undefined;

const activeAchievementLocks = new Set<string>();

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

export async function sendSinglePlayHeartbeat(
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

export async function runVideoQuest(
    quest: Quest,
    entry: ActiveRunnerEntry,
    onProgressChange: () => void,
): Promise<boolean> {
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
    onProgressChange();

    const remainingTime = Math.max(0, completionTarget - displayedProgress);
    const remainingReport = Math.max(0, reportTarget - reportedProgress);
    const playbackRate = remainingTime > 0 ? remainingReport / remainingTime : 1;

    if (remainingTime <= 0) {
        const ok = await reportSingleVideoProgress(
            fresh.id,
            clampFloat(reportTarget),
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
        ? clampFloat(Math.min(reportTarget, Math.max(maxReportedFloor, Math.floor(reportedProgress))))
        : clampFloat(reportTarget);

    const ok = await reportSingleVideoProgress(fresh.id, finalTimestamp, entry.abortController.signal, 3);
    if (ok) {
        entry.progress = completionTarget;
    }
    return ok;
}

export async function runPlayQuest(
    quest: Quest,
    entry: ActiveRunnerEntry,
    onProgressChange: () => void,
): Promise<boolean> {
    const fresh = refreshQuest(quest);
    const appId = entry.task.applications?.[0]?.id ?? fresh.config?.application?.id;
    if (!appId) {
        return false;
    }

    const targetSec = entry.target.adjusted;
    entry.progress = getQuestStoredProgress(fresh, entry.task);
    onProgressChange();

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

        let activeStreamKey = resolveStreamKey();
        if (entry.task.type === QuestTaskType.STREAM_ON_DESKTOP && !activeStreamKey) {
            return false;
        }

        let beat = await sendSinglePlayHeartbeat(fresh, entry, appId, activeStreamKey, false);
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

            activeStreamKey = resolveStreamKey();
            if (entry.task.type === QuestTaskType.STREAM_ON_DESKTOP && !activeStreamKey) {
                return false;
            }

            beat = await sendSinglePlayHeartbeat(refreshQuest(fresh), entry, appId, activeStreamKey, false);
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

export async function runAchievementQuest(
    quest: Quest,
    entry: ActiveRunnerEntry,
    userId: string,
    sessionValid: () => boolean,
): Promise<boolean> {
    const appId = entry.task.applications?.[0]?.id ?? quest.config?.application?.id;
    if (!appId || !SnowflakeUtils.isProbablyAValidSnowflake(appId) || !Native?.complete) {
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
