declare module "postmark" {
  export class MailClient {
    constructor(token: string);
    send(mail: { to: string; text: string }): Promise<void>;
  }
}

declare module "pg" {
  export class Pool {
    query(text: string, values?: readonly (string | number)[]): Promise<{ rows: { id: string }[] }>;
  }
}

declare module "bullmq" {
  export class Queue {
    constructor(name: string);
    add(name: string, data: { since: number }): Promise<void>;
  }
}
