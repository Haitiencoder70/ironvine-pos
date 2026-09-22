import { prisma } from '../src/lib/prisma';
import { logger } from '../src/lib/logger';
import { cacheService } from '../src/services/cacheService';
afterAll(async () => { await cacheService.close(); await prisma.$disconnect(); logger.close(); });
