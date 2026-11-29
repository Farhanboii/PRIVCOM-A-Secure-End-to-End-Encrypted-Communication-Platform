import { createApp } from "../../src/app";
import { prisma } from "../../src/config/prisma";

export const testApp = createApp();

const tablesInOrder = ["Attachment", "Message", "CallSession", "OneTimePreKey", "KeyBundle", "Session", "User"];

export const resetDatabaseState = async () => {
  await prisma.$transaction(
    tablesInOrder.map((table) => prisma.$executeRawUnsafe(`TRUNCATE TABLE "${table}" CASCADE`)),
  );
};

export const shutdownTestResources = async () => {
  await prisma.$disconnect();
};
