import { createHash, createHmac } from 'node:crypto';

/**
 * Invoice Registration Portal (IRP) adapter (IMP-18; SRS-005 §06 SR-05.3; BSD-006 §11).
 * Conditional: only registrations marked `einvoicing_required` use it. The real IRP
 * integration (GSP credentials, signed payloads) is a later decision; this interface and
 * the mock let the lifecycle, retries and reconciliation be built and tested now.
 */
export interface IrpIdentity {
  /** Supplier GSTIN, document type, official number and date identify a document at the IRP. */
  readonly gstin: string;
  readonly documentType: 'INV';
  readonly number: string;
  readonly date: string;
}

export interface IrpRegistered {
  readonly status: 'REGISTERED';
  readonly irn: string;
  readonly acknowledgementNo: string;
  readonly acknowledgementAt: Date;
  readonly signedQr: string;
  readonly providerRequestId: string;
}
export interface IrpRejected {
  readonly status: 'REJECTED';
  readonly errorCode: string;
  readonly providerRequestId: string;
}
export type IrpResult = IrpRegistered | IrpRejected;

/** The call's outcome is unknown (timeout, connection lost after sending). */
export class IrpUnknownOutcome extends Error {
  override readonly name = 'IrpUnknownOutcome';
}
/** The IRP could not be reached before anything was sent. */
export class IrpUnavailable extends Error {
  override readonly name = 'IrpUnavailable';
}

export interface IrpAdapter {
  readonly provider: string;
  /** Registers the frozen payload. May throw IrpUnknownOutcome or IrpUnavailable. */
  register(identity: IrpIdentity, payload: unknown): Promise<IrpResult>;
  /** Looks the document up by its identity (reconciliation); null if not registered. */
  lookup(identity: IrpIdentity): Promise<IrpRegistered | null>;
}

type Fault = 'unavailable' | 'timeout_before_send' | 'timeout_after_send' | 'reject';

/**
 * In-memory mock IRP for development and tests. IRNs are deterministic (SHA-256 of the
 * document identity, like the real IRN), so re-registering the same document never yields
 * a second IRN. Faults can be scripted to exercise retries and reconciliation.
 */
export class MockIrpAdapter implements IrpAdapter {
  readonly provider = 'mock-irp';
  private readonly registered = new Map<string, IrpRegistered>();
  private readonly faults: Fault[] = [];
  private ack = 112_010_000_000_000;
  registerCalls = 0;

  /** Queue faults for the next register calls, in order. */
  inject(...faults: Fault[]): void {
    this.faults.push(...faults);
  }

  private key(i: IrpIdentity): string {
    return `${i.gstin}|${i.documentType}|${i.number}|${i.date.slice(0, 4)}`;
  }

  register(identity: IrpIdentity): Promise<IrpResult> {
    this.registerCalls += 1;
    const fault = this.faults.shift();
    if (fault === 'unavailable') return Promise.reject(new IrpUnavailable('IRP unavailable'));
    if (fault === 'timeout_before_send') return Promise.reject(new IrpUnknownOutcome('timeout'));
    if (fault === 'reject')
      return Promise.resolve({
        status: 'REJECTED',
        errorCode: '2150',
        providerRequestId: `req-${String(this.registerCalls)}`,
      });
    const key = this.key(identity);
    const existing = this.registered.get(key);
    // The real IRP answers a duplicate with error 2150 plus the existing IRN details.
    const result: IrpRegistered = existing ?? {
      status: 'REGISTERED',
      irn: createHash('sha256').update(key).digest('hex'),
      acknowledgementNo: String((this.ack += 1)),
      acknowledgementAt: new Date(),
      signedQr: this.sign({ ...identity }),
      providerRequestId: `req-${String(this.registerCalls)}`,
    };
    this.registered.set(key, result);
    if (fault === 'timeout_after_send')
      return Promise.reject(new IrpUnknownOutcome('timeout after the request was sent'));
    return Promise.resolve(result);
  }

  lookup(identity: IrpIdentity): Promise<IrpRegistered | null> {
    return Promise.resolve(this.registered.get(this.key(identity)) ?? null);
  }

  private sign(claims: object): string {
    const body = Buffer.from(JSON.stringify({ ...claims, iss: 'mock-irp' })).toString('base64url');
    return `${body}.${createHmac('sha256', 'mock-irp-signing-key').update(body).digest('base64url')}`; // gitleaks:allow
  }
}
