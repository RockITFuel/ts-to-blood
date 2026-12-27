import { Queue } from "bullmq";

const emails = new Queue("emails");

export const stamp = (now = new Date()) => now.toISOString();

export const startReminders = () => {
  setInterval(async () => {
    const since = Date.now();
    await emails.add("reminder", { since });
  }, 60_000);
};
