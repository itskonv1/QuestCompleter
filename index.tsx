/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { isPluginEnabled } from "@api/PluginManager";
import { Button } from "@components/Button";
import ErrorBoundary from "@components/ErrorBoundary";
import { classNameFactory } from "@utils/css";
import { classes } from "@utils/misc";
import definePlugin from "@utils/types";
import { findComponentByCodeLazy, onceReady } from "@webpack";
import { React, useEffect, useReducer } from "@webpack/common";
import type { JSX } from "react";

import {
    bumpAccountGeneration,
    createEnrollmentSessionGuard,
    fetchAndDispatchQuests,
    getAllActiveRunners,
    getQuestButtonLabelAndAction,
    getQuestEmbedProgressOverride,
    getQuestPanelProgressOverride,
    getStackPatchHealth,
    markHeartbeatStackPatch,
    markVideoStackPatch,
    notifyIfNewlyCompleted,
    startAutoFetchLoop,
    stopAllQuestActivity,
    stopQuestRunner,
    stopRunnersForRunningGames,
    subscribeRerender,
    syncAllQuests,
} from "./completion";
import {
    formatDurationClock,
    getQuestAccessSuspensionDate,
    type Quest,
    sanitizeStackTrace,
} from "./helpers";
import { settings } from "./settings";

const cl = classNameFactory("vc-quest-completer-");

interface ManaQuestButtonProps {
    size: string;
    variant: string;
    disabled: boolean;
    fullWidth: boolean;
    icon?: string;
    text: string;
    onClick: () => void;
}

const ManaButton = findComponentByCodeLazy("BUTTON_LOADING_STARTED_LABEL)),") as React.ComponentType<ManaQuestButtonProps>;

const PANEL_SETTINGS_KEYS = [
    "autoStart",
    "autoComplete",
    "parallelExecution",
] as const;

let syncDebounceTimer: ReturnType<typeof setTimeout> | undefined;
let pluginStarted = false;

function scheduleSync(delayMs: number = 500): void {
    if (!pluginStarted) {
        return;
    }
    clearTimeout(syncDebounceTimer);
    syncDebounceTimer = setTimeout(() => {
        syncDebounceTimer = undefined;
        syncAllQuests();
    }, delayMs);
}

function useLiveRerender(): number {
    const [tick, bump] = useReducer((n: number) => n + 1, 0);
    useEffect(() => subscribeRerender(bump), []);
    return tick;
}

function EnrolledQuestButtonInner(props: { quest: Quest; size: string; }): JSX.Element | null {
    useLiveRerender();
    const buttonProps = getQuestButtonLabelAndAction({ quest: props.quest });
    if (!buttonProps) {
        return null;
    }

    return (
        <ManaButton
            size={props.size}
            variant="secondary"
            disabled={false}
            fullWidth={true}
            {...buttonProps}
        />
    );
}

const EnrolledQuestButton = ErrorBoundary.wrap(EnrolledQuestButtonInner, { noop: true });

function QuestStatusPanelInner(): JSX.Element {
    useLiveRerender();
    const cfg = settings.use([...PANEL_SETTINGS_KEYS]);
    const runners = getAllActiveRunners();
    const stackHealth = getStackPatchHealth();
    const suspendedUntil = getQuestAccessSuspensionDate();

    return (
        <div className={cl("panel")}>
            <div className={cl("header")}>
                <div className={cl("badges")}>
                    <span className={classes(cl("pill"), stackHealth.ready ? cl("pill-ok") : cl("pill-warn"))}>
                        {stackHealth.ready ? "Stack Guard Active" : "Restart Required"}
                    </span>
                    <span className={cl("pill")}>
                        {cfg.parallelExecution ? "Parallel Mode" : "Sequential Mode"}
                    </span>
                    {suspendedUntil && (
                        <span className={classes(cl("pill"), cl("pill-warn"))}>
                            {`Suspended until ${suspendedUntil.toLocaleDateString()}`}
                        </span>
                    )}
                </div>
                <div className={cl("actions")}>
                    <Button
                        size="small"
                        variant="secondary"
                        onClick={() => {
                            void fetchAndDispatchQuests?.();
                            scheduleSync(250);
                        }}
                    >
                        Sync Quests
                    </Button>
                    {runners.length > 0 && (
                        <Button
                            size="small"
                            variant="dangerSecondary"
                            onClick={() => stopAllQuestActivity(true)}
                        >
                            Stop All
                        </Button>
                    )}
                </div>
            </div>

            {runners.length === 0 ? (
                <div className={cl("meta")}>
                    {suspendedUntil
                        ? "Discord has temporarily suspended Quest access on this account. Automation is paused automatically."
                        : cfg.autoStart || cfg.autoComplete
                            ? "Idle and monitoring for eligible quests."
                            : "Automatic quest handling is currently turned off below."}
                </div>
            ) : (
                <div className={cl("list")}>
                    {runners.map(runner => {
                        const total = Math.max(1, runner.target.adjusted);
                        const pct = Math.min(100, Math.floor((runner.progress / total) * 100));
                        const rem = Math.max(0, total - runner.progress);
                        return (
                            <div key={runner.questId} className={cl("row")}>
                                <div className={cl("row-top")}>
                                    <span>{runner.questName}</span>
                                    <span className={cl("meta")}>
                                        {runner.status === "queued"
                                            ? "Queued"
                                            : `${pct}% (${formatDurationClock(rem)})`}
                                    </span>
                                </div>
                                <div className={cl("bar-track")}>
                                    <div className={cl("bar-fill")} style={{ width: `${pct}%` }} />
                                </div>
                                <div className={cl("row-top")}>
                                    <span className={cl("meta")}>{runner.task.type}</span>
                                    <Button
                                        size="min"
                                        variant="secondary"
                                        onClick={() => stopQuestRunner(runner.questId, { manual: true, sendTerminal: true })}
                                    >
                                        Stop
                                    </Button>
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}
        </div>
    );
}

const QuestStatusPanel = ErrorBoundary.wrap(QuestStatusPanelInner, { noop: true });

interface UserStatusSnakeOrCamel {
    questId?: string;
    quest_id?: string;
    completedAt?: string | null;
    completed_at?: string | null;
    claimedAt?: string | null;
    claimed_at?: string | null;
}

export default definePlugin({
    name: "QuestCompleter",
    description: "Automatically enrolls and completes Discord quests in parallel using native client actions.",
    authors: [{ id: 1116331098801180722n, name: "Y3X" }],
    tags: ["Activity", "Utility", "Customisation"],

    settings,
    settingsAboutComponent: QuestStatusPanel,

    markVideoStackPatch,
    markHeartbeatStackPatch,
    sanitizeStackTrace,
    createEnrollmentSessionGuard,
    getQuestButtonProps: getQuestButtonLabelAndAction,
    getQuestPanelPercentComplete: getQuestPanelProgressOverride,
    getQuestEmbedProgress: getQuestEmbedProgressOverride,
    useLiveRerender,

    renderEnrolledQuestButton(args: { quest: Quest; size: string; }): JSX.Element | null {
        return <EnrolledQuestButton quest={args.quest} size={args.size} />;
    },

    shouldPatchQuestButtons(): boolean {
        return !isPluginEnabled("Questify");
    },

    patches: [
        {
            find: "NetworkActionNames.QUEST_VIDEO_PROGRESS,",
            group: true,
            replacement: [
                {
                    match: /(async function \i\(\i,\i\)\{await \i\.\i\.post\(\{url:\i\.\i\.QUESTS_VIDEO_PROGRESS.{0,250}?stack_trace:)(?:Error\(\)\.stack\?\?""|"")/,
                    replace: "$self.markVideoStackPatch();$1$self.sanitizeStackTrace(Error().stack)",
                },
                {
                    match: /(async function \i\(\i\)\{let\{questId:\i,streamKey:\i.{0,450}?stack_trace:)(?:Error\(\)\.stack\?\?""|"")/,
                    replace: "$self.markHeartbeatStackPatch();$1$self.sanitizeStackTrace(Error().stack)",
                },
            ],
        },
        {
            find: 'type:"QUESTS_ENROLL_BEGIN",',
            noWarn: true,
            replacement: [
                {
                    noWarn: true,
                    match: /\i\.\i\.dispatch\(\{type:"QUESTS_ENROLL_BEGIN",questId:\i\}\);/,
                    replace: "const vcQcpSessionOk=$self.createEnrollmentSessionGuard();$&",
                },
                {
                    noWarn: true,
                    match: /(?=return \i\.\i\.dispatch\(\{type:"QUESTS_ENROLL_SUCCESS",)/,
                    replace: 'if(typeof vcQcpSessionOk==="function"&&!vcQcpSessionOk())return{type:"cancelled"};',
                },
                {
                    noWarn: true,
                    match: /catch\{(return \i\.\i\.dispatch\(\{type:"QUESTS_ENROLL_FAILURE",questId:\i\}\),\{type:"unknown_error")/,
                    replace: 'catch(error){if(typeof vcQcpSessionOk==="function"&&!vcQcpSessionOk())return{type:"cancelled"};$1,error',
                },
            ],
        },
        {
            find: "trackQuestVideoFocusChange:",
            noWarn: true,
            predicate: () => settings.plain.preventVideoPause,
            replacement: {
                match: /(?<=pauseOnLostVisibility:)!\i/,
                replace: "false",
            },
        },
        {
            find: ",{progressTextAnimation:",
            noWarn: true,
            predicate: () => !isPluginEnabled("Questify"),
            replacement: {
                match: /(let\{percentComplete:[^}]{1,200}\}=)(\i)/,
                replace: "const vcQcpProgress=$self.getQuestPanelPercentComplete({...$2,quest:$2.children?.props?.quest});$1Object.assign({},$2,vcQcpProgress??{})",
            },
        },
        {
            find: ".GameProfileSources.QuestEmbed,",
            noWarn: true,
            predicate: () => !isPluginEnabled("Questify"),
            replacement: [
                {
                    noWarn: true,
                    match: /(?<=function \i\(\i\)\{)(?=let\{quest:\i,location:\i,questContentPosition:\i,sourceQuestContent:)/,
                    replace: "void $self.useLiveRerender();",
                },
                {
                    noWarn: true,
                    match: /(?<=\{completedRatio:\i,completedRatioDisplay:\i\}=)(\(0,\i\.\i\)\((\i)\))/,
                    replace: "Object.assign({},$1,$self.getQuestEmbedProgress($2)??{})",
                },
            ],
        },
        {
            find: "config.taskConfigV2.tasks).length)return",
            group: true,
            noWarn: true,
            predicate: () => !isPluginEnabled("Questify"),
            replacement: [
                {
                    match: /(?<=,text:\i,icon:\i,iconPosition:\i,fullWidth:!0)(?=,"aria-disabled":\i\|\|void 0)/,
                    replace: ",...($self.getQuestButtonProps(arguments[0])??{})",
                },
                {
                    match: /(case \i\.\i\.(?:ENROLLED|INCOMPLETE):return)(?=\(0,\i\.jsx\)\(\i,\{quest:(\i),taskType:\i(?:\.type)?,size:(\i),)/g,
                    replace: "$1 $self.renderEnrolledQuestButton({quest:$2,size:$3})||",
                },
            ],
        },
    ],

    flux: {
        QUESTS_FETCH_CURRENT_QUESTS_SUCCESS() {
            scheduleSync(400);
        },
        QUESTS_ENROLL_SUCCESS() {
            scheduleSync(400);
        },
        QUESTS_CLAIM_REWARD_SUCCESS() {
            scheduleSync(400);
        },
        QUESTS_SEND_HEARTBEAT_SUCCESS() {
            scheduleSync(800);
        },
        QUESTS_USER_STATUS_UPDATE(payload: { user_status?: UserStatusSnakeOrCamel; userStatus?: UserStatusSnakeOrCamel; }) {
            const status = payload.userStatus ?? payload.user_status;
            const questId = status?.questId ?? status?.quest_id;
            const completedAt = status?.completedAt ?? status?.completed_at;
            const claimedAt = status?.claimedAt ?? status?.claimed_at;

            notifyIfNewlyCompleted(questId, completedAt, claimedAt);
            scheduleSync(500);
        },
        RUNNING_GAMES_CHANGE(payload: { games?: { id?: string; }[]; }) {
            const ids = (payload.games ?? [])
                .map(g => g.id)
                .filter((id): id is string => typeof id === "string" && id.length > 0);
            stopRunnersForRunningGames(ids);
        },
        CONNECTION_OPEN() {
            startAutoFetchLoop();
            scheduleSync(1200);
        },
        LOGIN_SUCCESS() {
            bumpAccountGeneration();
            stopAllQuestActivity(false);
            startAutoFetchLoop();
            scheduleSync(1500);
        },
        LOGOUT() {
            bumpAccountGeneration();
            clearTimeout(syncDebounceTimer);
            syncDebounceTimer = undefined;
            stopAllQuestActivity(true);
        },
    },

    start() {
        pluginStarted = true;
        void onceReady.then(() => {
            if (!pluginStarted) {
                return;
            }
            startAutoFetchLoop();
            scheduleSync(800);
            void fetchAndDispatchQuests?.();
        });
    },

    stop() {
        pluginStarted = false;
        clearTimeout(syncDebounceTimer);
        syncDebounceTimer = undefined;
        stopAllQuestActivity(true);
    },
});
