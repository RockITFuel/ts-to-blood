// A made-up server in a process of its own, for the tests of what goes out. An order gets a mail and a call to the stock, and
// every fault is a way in which a translated server could do that otherwise. It knows nothing of who compares it.
import { randomUUID } from "node:crypto";
import { createServer, request } from "node:http";

const { OUTSIDE = "", FAULT = "" } = process.env;

let orders = [];

const post = (url, body) =>
  new Promise((resolve) => {
    const sent = request(url, { method: "POST" }, (response) => {
      response.resume();
      response.on("end", () => resolve(response.statusCode));
    });

    // An order stands, also when the mail did not go: so nobody would see it in the answer.
    sent.on("error", () => resolve(0));
    sent.end(JSON.stringify(body));
  });

const work = {
  "/order": async ({ to }) => {
    const order = { id: randomUUID(), to, at: new Date().toISOString() };

    const mail = () =>
      post(`${OUTSIDE}/mail`, { to: FAULT === "other-person" ? "x@y.test" : to, order: order.id });

    const stock = () => post(`${OUTSIDE}/stock`, { order: order.id });

    orders.push(order);

    if (FAULT === "other-order") await stock();

    if (FAULT !== "no-mail") await mail();

    if (FAULT === "mail-twice") await mail();

    if (FAULT !== "other-order") await stock();

    if (FAULT === "not-captured") await post(`${OUTSIDE}/metrics`, {});

    if (FAULT === "to-the-world") await post("http://192.0.2.1/", {});

    if (FAULT === "looks-up-a-name") await post("http://nobody.invalid/", {});

    return order;
  },
  "/rows": async () => orders,
  "/restore": async () => {
    orders = [];

    return null;
  },
};

createServer((incoming, response) => {
  let text = "";

  incoming.on("data", (part) => (text += part));
  incoming.on("end", async () =>
    response.end(JSON.stringify(await work[incoming.url](JSON.parse(text || "{}")))),
  );
}).listen(0, "127.0.0.1", function () {
  console.log(this.address().port);
});
