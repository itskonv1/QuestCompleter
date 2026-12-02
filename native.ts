/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { randomUUID } from "crypto";
import type { IpcMainInvokeEvent } from "electron";

const ALLOWED_ORIGINS = new Set([
    "https://discord.com",
    "https://canary.discord.com",
    "https://ptb.discord.com",
]);

const REQUEST_TIMEOUT_MS = 30_000;
const MAX_RESPONSE_BYTES = 65_536;
const MAX_QUEST_TARGET = 86_400;

export interface NativeCompleteResult {
    success: boolean;
    error: string | null;
}

export async function complete(
    event: IpcMainInvokeEvent,
    appId: unknown,
    authCode: unknown,
    questTarget: unknown,
    questId: unknown,
    proxyTicket?: unknown,
    instanceId?: unknown,
): Promise<NativeCompleteResult> {
    if (!isTrustedSender(event)) {
        return { success: false, error: "Untrusted IPC sender." };
    }

    if (
        !isSnowflake(appId)
        || !isSnowflake(questId)
        || !isAuthCode(authCode)
        || !isQuestTarget(questTarget)
        || !isProxyTicket(proxyTicket)
        || !isInstanceId(instanceId)
    ) {
        return { success: false, error: "Invalid achievement completion parameters." };
    }

    const origin = new URL(`https://${appId}.discordsays.com/`);
    const resolvedInstanceId = instanceId ?? randomUUID();
    const activityReferrer = buildActivityReferrer(origin, resolvedInstanceId, proxyTicket);
    const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);

    const authResult = await authorizeActivity(origin, authCode, questId, activityReferrer, signal);
    if (!authResult.token) {
        return { success: false, error: `AUTH: ${authResult.error ?? "Failed."}` };
    }

    if (!isTrustedSender(event)) {
        return { success: false, error: "Renderer frame closed before completion." };
    }

    const progressResult = await submitActivityProgress(
        origin,
        authResult.token,
        questTarget,
        questId,
        activityReferrer,
        signal,
    );

    if (!progressResult.success) {
        return { success: false, error: `PROGRESS: ${progressResult.error ?? "Failed."}` };
    }

    return { success: true, error: null };
}

function isTrustedSender(event: IpcMainInvokeEvent): boolean {
    if (event.sender.isDestroyed()) {
        return false;
    }

    const frame = event.senderFrame;
    return frame != null && frame === event.sender.mainFrame && ALLOWED_ORIGINS.has(frame.origin);
}

function isSnowflake(value: unknown): value is string {
    return typeof value === "string" && /^[1-9]\d{0,19}$/.test(value) && BigInt(value) <= 0xffffffffffffffffn;
}

function isAuthCode(value: unknown): value is string {
    return typeof value === "string" && /^[A-Za-z0-9_-]{8,128}$/.test(value);
}

function isJwtToken(value: unknown): value is string {
    return typeof value === "string" && value.length <= 4096 && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value);
}

function isQuestTarget(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= MAX_QUEST_TARGET;
}

function isProxyTicket(value: unknown): value is string | undefined {
    return value === undefined || (
        typeof value === "string"
        && value.length <= 4096
        && /^[A-Za-z0-9+/=_-]+\.[A-Za-z0-9+/=_-]+(?:\.[A-Za-z0-9+/=_-]+)?$/.test(value)
    );
}

function isInstanceId(value: unknown): value is string | undefined {
    return value === undefined || (
        typeof value === "string"
        && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
    );
}

function buildActivityReferrer(origin: URL, instanceId: string, proxyTicket?: string): string | undefined {
    if (!proxyTicket) {
        return undefined;
    }

    const referrer = new URL(origin);
    referrer.searchParams.set("instance_id", instanceId);
    referrer.searchParams.set("platform", "desktop");
    referrer.searchParams.set("discord_proxy_ticket", proxyTicket);
    return referrer.toString();
}

function buildActivityHeaders(questId: string, authToken: string, activityReferrer?: string): Record<string, string> {
    const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "X-Auth-Token": authToken,
        "X-Discord-Quest-ID": questId,
    };

    if (activityReferrer) {
        headers.Referer = activityReferrer;
    }

    return headers;
}

async function readBoundedText(response: Response): Promise<string | null> {
    const reader = response.body?.getReader();
    if (!reader) {
        return "";
    }

    const decoder = new TextDecoder();
    let totalBytes = 0;
    let output = "";

    try {
        while (true) {
            const chunk = await reader.read();
            if (chunk.done) {
                break;
            }

            totalBytes += chunk.value.byteLength;
            if (totalBytes > MAX_RESPONSE_BYTES) {
                await reader.cancel();
                return null;
            }

            output += decoder.decode(chunk.value, { stream: true });
        }

        output += decoder.decode();
        return output;
    } catch {
        return null;
    }
}

function parseJsonObject(raw: string | null): Record<string, unknown> | null {
    if (!raw) {
        return null;
    }

    try {
        const parsed: unknown = JSON.parse(raw);
        if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
            return parsed as Record<string, unknown>;
        }
    } catch {
        return null;
    }

    return null;
}

function scrubSecrets(text: string, secrets: readonly (string | undefined | null)[]): string {
    let scrubbed = text;
    for (const secret of secrets) {
        if (secret) {
            scrubbed = scrubbed
                .replaceAll(secret, "[redacted]")
                .replaceAll(encodeURIComponent(secret), "[redacted]");
        }
    }
    return scrubbed;
}

async function authorizeActivity(
    origin: URL,
    authCode: string,
    questId: string,
    activityReferrer: string | undefined,
    signal: AbortSignal,
): Promise<{ token: string | null; error: string | null; }> {
    try {
        const response = await fetch(new URL("/.proxy/acf/authorize", origin), {
            method: "POST",
            headers: buildActivityHeaders(questId, "", activityReferrer),
            body: JSON.stringify({ code: authCode }),
            redirect: "error",
            signal,
        });

        const raw = await readBoundedText(response);
        if (!response.ok) {
            return { token: null, error: `HTTP ${response.status}.` };
        }

        const data = parseJsonObject(raw);
        const token = data?.token;
        if (!isJwtToken(token)) {
            return { token: null, error: "Malformed authorization token." };
        }

        return { token, error: null };
    } catch {
        return { token: null, error: "Authorization request failed or timed out." };
    }
}

async function submitActivityProgress(
    origin: URL,
    authToken: string,
    questTarget: number,
    questId: string,
    activityReferrer: string | undefined,
    signal: AbortSignal,
): Promise<{ success: boolean; error: string | null; }> {
    try {
        const response = await fetch(new URL("/.proxy/acf/quest/progress", origin), {
            method: "POST",
            headers: buildActivityHeaders(questId, authToken, activityReferrer),
            body: JSON.stringify({ progress: questTarget, quest_id: questId }),
            redirect: "error",
            signal,
        });

        const raw = await readBoundedText(response);
        const data = parseJsonObject(raw);

        if (response.ok && data?.status === "ok") {
            return { success: true, error: null };
        }

        const proxyTicket = activityReferrer
            ? new URL(activityReferrer).searchParams.get("discord_proxy_ticket")
            : null;
        const safeDetail = scrubSecrets(raw ?? "", [authToken, activityReferrer, proxyTicket]).slice(0, 240);

        return {
            success: false,
            error: `HTTP ${response.status}.${safeDetail ? ` ${safeDetail}` : ""}`,
        };
    } catch {
        return { success: false, error: "Progress request failed or timed out." };
    }
}
