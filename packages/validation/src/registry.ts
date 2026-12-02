import { z } from 'zod';

/**
 * Registry of named contract schemas. Every schema registered here becomes an
 * OpenAPI `components.schemas` entry with the given id (see openapi.ts).
 */
export const contracts = z.registry<{ id: string; description?: string }>();
