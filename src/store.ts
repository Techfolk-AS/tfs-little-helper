import { Firestore } from '@google-cloud/firestore';

import type { Booking, Delivery } from './model.js';

export interface StateStore {
  claimRun(id: string, now: Date): Promise<boolean>;
  releaseRun(id: string): Promise<void>;
  list(): Promise<Booking[]>;
  save(booking: Booking): Promise<void>;
  reserve(key: string, delivery: Delivery): Promise<boolean>;
  finishRun(id: string, result: object): Promise<void>;
}
export class Store implements StateStore {
  private db: Firestore;
  private root: string;
  constructor(projectId: string, namespace: string) {
    this.db = new Firestore({ projectId, ignoreUndefinedProperties: true });
    this.root = `ventilation/${namespace}`;
  }
  async claimRun(id: string, now: Date) {
    const ref = this.db.doc(`${this.root}/locks/runner`);
    return this.db.runTransaction(async (tx) => {
      const lock = (await tx.get(ref)).data();
      if (lock && Number(lock.expiresAt) > now.getTime()) return false;
      tx.set(ref, { holder: id, expiresAt: now.getTime() + 15 * 60_000 });
      return true;
    });
  }
  async releaseRun(id: string) {
    const ref = this.db.doc(`${this.root}/locks/runner`);
    await this.db.runTransaction(async (tx) => {
      if ((await tx.get(ref)).data()?.holder === id) tx.delete(ref);
    });
  }
  async list() {
    return (await this.db.collection(`${this.root}/bookings`).get()).docs.map(
      (doc) => doc.data() as Booking,
    );
  }
  async save(booking: Booking) {
    await this.db.doc(`${this.root}/bookings/${booking.key}`).set(booking);
  }
  async reserve(key: string, delivery: Delivery) {
    const ref = this.db.doc(`${this.root}/bookings/${key}`);
    return this.db.runTransaction(async (tx) => {
      const current = (await tx.get(ref)).data() as Booking | undefined;
      if (
        !current ||
        current.acknowledgedAt ||
        current.pending ||
        current.lastSentLocalDate === delivery.localDate
      )
        return false;
      tx.update(ref, { pending: delivery });
      return true;
    });
  }
  async finishRun(id: string, result: object) {
    await this.db
      .doc(`${this.root}/runs/${id}`)
      .set({ ...result, finishedAt: new Date().toISOString() });
  }
}
