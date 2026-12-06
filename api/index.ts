import type { Express, Request, Response } from 'express';
import { createApp } from '../server.ts';

let appPromise: Promise<Express> | null = null;

export default async function handler(req: Request, res: Response): Promise<void> {
  if (!appPromise) {
    appPromise = createApp();
  }
  const app = await appPromise;
  app(req, res);
}
