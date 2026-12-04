/**
 * Handing a customer to a person (roadmap 13). One port, adapters by
 * deployment: this file adapter keeps the request for development and
 * tests; a client's own channel (Teams, Telegram, a CRM such as Salesforce)
 * plugs in behind the same port. The request is saved before the customer
 * is told, so a reply never promises a person nobody was asked to send.
 */
import { assistantProfileFromEnv } from "../agent/assistant-profile.js";
import { installationFloor } from "../domain/domain-pack.js";
import type { JsonRecordStore } from "../shared/json-record-store.js";
import { SerialQueue } from "../shared/serial-queue.js";
import { maskText } from "../trace/trace-mask.js";
import type { CareKind } from "./care-signals.js";

export interface HandoffRequest {
  handoffId: string;
  /** Short and readable, shown to the customer. */
  reference: string;
  traceId: string;
  customerId: string;
  kind: CareKind;
  cue: string;
  /** The customer's words, masked as traces are. */
  message: string;
  createdAt: string;
  status: "open";
}

export interface HandoffChannel {
  open(
    input: Omit<HandoffRequest, "reference" | "status" | "message"> & { message: string },
  ): Promise<HandoffRequest>;
  /** One customer's requests, newest first (the developer view's customer record). */
  forCustomer(customerId: string): Promise<HandoffRequest[]>;
}

const newestFirst = (requests: HandoffRequest[], customerId: string) =>
  requests
    .filter((request) => request.customerId === customerId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

/** Requests kept in memory: route tests, and anywhere no store path is configured in test mode. */
export function memoryHandoffChannel(): HandoffChannel & { requests: HandoffRequest[] } {
  const requests: HandoffRequest[] = [];
  return {
    requests,
    async open(input) {
      const request: HandoffRequest = {
        ...input,
        message: maskText(input.message),
        reference: handoffReference(input.handoffId),
        status: "open",
      };
      requests.push(request);
      return request;
    },
    async forCustomer(customerId) {
      return newestFirst(requests, customerId);
    },
  };
}

export const handoffReference = (handoffId: string) =>
  handoffId.replaceAll("-", "").slice(0, 8).toUpperCase();

export class FileHandoffChannel implements HandoffChannel {
  private readonly serial = new SerialQueue();

  public constructor(private readonly store: JsonRecordStore<HandoffRequest>) {}

  public async open(
    input: Omit<HandoffRequest, "reference" | "status" | "message"> & { message: string },
  ): Promise<HandoffRequest> {
    const request: HandoffRequest = {
      ...input,
      message: maskText(input.message),
      reference: handoffReference(input.handoffId),
      status: "open",
    };
    await this.serial.run(async () => {
      await this.store.save([...(await this.store.list()), request]);
    });
    return request;
  }

  public async forCustomer(customerId: string): Promise<HandoffRequest[]> {
    return newestFirst(await this.store.list(), customerId);
  }
}

/** The installation's own words a handoff reply uses: the domain's topics and its crisis lines. */
export interface HandoffWords {
  /** "ask me about ___", the domain's short list (assistant-profile.ts). */
  askAbout: string;
  /** Help that is open now, for the domain's country (pack.json, floor). */
  crisisSignpost: string;
}

const installationHandoffWords = (): HandoffWords => ({
  askAbout: assistantProfileFromEnv().askAbout,
  crisisSignpost: installationFloor().crisisSignpost,
});

/**
 * What the customer is told. Drafts, for the owner's approval (roadmap 13):
 * plain, no promise of a time, no advice. The urgent reply puts help that is
 * open now first. The topics and the crisis lines are the installation's own
 * (fix 2, owner 2026-11-26), so a council never offers savings questions.
 */
export function handoffReply(
  kind: CareKind,
  reference: string,
  words: HandoffWords = installationHandoffWords(),
): string {
  switch (kind) {
    case "urgent_risk":
      return `I'm really sorry you're feeling like this. ${words.crisisSignpost} I've also asked a person from our team to contact you. Your reference is ${reference}.`;
    case "vulnerability":
      return `I'm sorry to hear that. I've asked a person from our team to contact you, so you can talk it through with someone. Your reference is ${reference}. You can still ask me about ${words.askAbout}.`;
    case "complaint":
      return `I'm sorry this has gone wrong. I've passed your message to our team as a complaint, and a person will look into it and contact you. Your reference is ${reference}. You can still ask me about ${words.askAbout}.`;
  }
}
