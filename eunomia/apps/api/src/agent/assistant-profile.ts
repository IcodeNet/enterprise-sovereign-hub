/**
 * Who the assistant is: its name, role, what it can and cannot do, and how a
 * customer reaches a person. One source for both places that speak for the
 * assistant (the "what can you do?" reply and the composer's identity line),
 * so they can never disagree. Each line here must match a real capability or
 * policy; when a tool or policy changes, this list changes with it.
 *
 * The name and the platform are deployment settings, because each platform
 * that buys Eunomia may brand it differently.
 */

import { installationBranding } from "../domain/domain-pack.js";

export interface AssistantProfile {
  name: string;
  /** Who the assistant works for: the savings platform (never "a bank"), or a council. */
  platform: string;
  /** What it is, from the installation's domain pack: "the savings assistant", "the residents' assistant". */
  role: string;
  /** "I can help with ___, or general questions": the domain's own list. */
  helpWith: string;
  /** "ask me about ___": the domain's own short list. */
  askAbout: string;
  canDo: string[];
  wontDo: string[];
  /** How to reach a person, in the words of the UI control that does it. */
  handoff: string;
}

/**
 * The profile for this installation (docs/installation-extraction.md): the
 * domain's default wording with the platform's branding over it
 * (`clients/<id>/instance.json`), and, until the settings move out of env
 * (fix 3), EUNOMIA_ASSISTANT_NAME and EUNOMIA_PLATFORM_NAME over both.
 */
export function assistantProfileFromEnv(env: NodeJS.ProcessEnv = process.env): AssistantProfile {
  const branding = installationBranding(env);
  return {
    name: env.EUNOMIA_ASSISTANT_NAME?.trim() || branding.assistantName,
    platform: env.EUNOMIA_PLATFORM_NAME?.trim() || branding.platformName,
    role: branding.role,
    canDo: branding.canDo,
    wontDo: branding.wontDo,
    helpWith: branding.helpWith,
    askAbout: branding.askAbout,
    handoff: "Request human review",
  };
}

/** The opening sentence both the about reply and the composer's system prompt use. */
export function identityLine(profile: AssistantProfile): string {
  return `${profile.name}, ${profile.role} for ${profile.platform}`;
}

/** The reply to a question it cannot take: what it can help with, in the domain's own words. */
export function cannotHelpReply(profile: AssistantProfile = assistantProfileFromEnv()): string {
  return `I can help with ${profile.helpWith}, or general questions. What would you like to know?`;
}

/** The plain-English answer to "who are you?" / "what can you do for me?". */
export function aboutReply(profile: AssistantProfile): string {
  return [
    `I'm ${identityLine(profile)}. I can:`,
    ...profile.canDo.map((item) => `• ${item}`),
    `I won't ${profile.wontDo.join(", or ")}.`,
    `If you'd like a person to look at something, use "${profile.handoff}".`,
  ].join("\n");
}
