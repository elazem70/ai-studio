import { PrismaClient } from '@prisma/client'

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined
}

export const db =
  globalForPrisma.prisma ??
  new PrismaClient()
  // بدون log:['query'] — كانت تُغرق نافذة next-server بمئات أسطر SQL
  // («يفتح عدد صفحات» عند فتح المشروع — بلاغ 2026-11-13). كل استعلام
  // كان يُطبع في الكونسول؛ حذفها لا يؤثر على الوظيفة إطلاقًا.

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = db