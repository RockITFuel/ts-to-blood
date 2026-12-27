import { expect, test } from "bun:test";
import { shapeOf } from "../src/shapes.ts";

/** One query is one shape, whatever the length of a list; two queries stay two. */

test("a list of any length is one parameter", () => {
  const one = shapeOf("select id from jar where id in ($1) and label = $2", ["1", "fig"]);

  const more = shapeOf("select id from jar where id in ($1, $2, $3) and label = $4", [
    "1",
    "2",
    'a"b',
    "fig",
  ]);

  expect(one.text).toBe("select id from jar where id = any ($1) and label = $2");
  expect(more.text).toBe(one.text);
  expect(more.parameters).toEqual(['{"1","2","a\\"b"}', "fig"]);
});

test("a list that is left out stays another one", () => {
  expect(shapeOf("where id not in ($1, $2)", ["1", null])).toEqual({
    text: "where id <> all ($1)",
    parameters: ['{"1",NULL}'],
  });
});

test("everything else keeps its text and its parameters", () => {
  const text = "select id from jar where id = $2 or shelf_id = $2 or label = $1";

  expect(shapeOf(text, ["a", "2"])).toEqual({
    text: "select id from jar where id = $1 or shelf_id = $1 or label = $2",
    parameters: ["2", "a"],
  });
});
