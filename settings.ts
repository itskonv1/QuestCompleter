/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { OptionType } from "@utils/types";

export interface QuestCompleterPrivateSettings {
    rateLimitBlockedUntil?: Record<string, number>;
}

export const settings = definePluginSettings({
    autoStart: {
        description: "Automatically accept and enroll in available quests.",
        type: OptionType.BOOLEAN,
        default: true,
    },
    autoComplete: {
        description: "Automatically complete enrolled quests in the background.",
        type: OptionType.BOOLEAN,
        default: true,
    },
    parallelExecution: {
        description: "Complete all active quests simultaneously with desynchronized timing.",
        type: OptionType.BOOLEAN,
        default: true,
    },
    autoFetchQuests: {
        description: "Periodically check for newly released quests in the background.",
        type: OptionType.BOOLEAN,
        default: true,
    },
    showNotifications: {
        description: "Show toast notifications when quests are enrolled or completed.",
        type: OptionType.BOOLEAN,
        default: true,
    },
    showProgressBar: {
        description: "Display live background progress on Discord quest bars and embeds.",
        type: OptionType.BOOLEAN,
        default: true,
    },
    preventVideoPause: {
        description: "Keep quest videos playing when the Discord window loses focus.",
        type: OptionType.BOOLEAN,
        default: true,
        restartNeeded: true,
    },
    completeVideoQuestsQuicker: {
        description: "Fast forward video quests using elapsed enrollment time instead of natural playback.",
        type: OptionType.BOOLEAN,
        default: false,
    },
    makeMobileVideoQuestsDesktopCompatible: {
        description: "Allow mobile video quests to be completed from desktop.",
        type: OptionType.BOOLEAN,
        default: false,
    },
    allowDesktopV2Fallback: {
        description: "Allow Play on Desktop V2 heartbeats when no console or activity alternative exists.",
        type: OptionType.BOOLEAN,
        default: false,
    },
    debugMode: {
        description: "Log detailed quest runner diagnostics to the console.",
        type: OptionType.BOOLEAN,
        default: false,
    },
}).withPrivateSettings<QuestCompleterPrivateSettings>();
