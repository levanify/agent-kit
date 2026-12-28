let query = {};
async function recall(next) {
  query = next;
  show(await tool("memory_recall", query));
}
function show(content) {
  const q = input("Search personal memory", query.query ?? "");
  const search = () => recall({ query: q.value });
  q.onkeydown = (e) => {
    if (e.key === "Enter" && !e.isComposing) run(search);
  };
  const fact = input("Fact to remember");
  const save = button(
    "Remember",
    async () => {
      if (!fact.value.trim()) return;
      const result = await tool("memory_remember", { text: fact.value.trim() });
      await recall({ query: fact.value.trim() });
      say(result);
    },
    "main",
  );
  const actions = node("div", null, "links");
  for (const id of new Set(content.match(/\bf_[a-z0-9]+\b/g) ?? [])) {
    actions.append(button("Review " + id, () => recall({ id })));
  }
  if (writable && query.id?.startsWith("f_")) {
    const remove = button("Forget", () => {
      actions.replaceChildren(
        button("Confirm forget", async () => {
          await tool("memory_forget", { id: query.id });
          await recall({});
          say(
            "Forgotten. Permanent erasure is available in the Memory dashboard.",
          );
        }),
        button("Cancel", () => show(content)),
      );
    });
    actions.append(remove);
  }
  work.replaceChildren(
    row(q, button("Recall", search)),
    ...(writable ? [row(fact, save)] : []),
    actions,
    node("pre", content),
    node(
      "small",
      "Only save a fact you want to share with your own authorized connections. Manage confirmations and erasure in your Memory dashboard.",
    ),
  );
  say("Personal memory · Shared workspace search excludes these results.");
}
boot(
  (content) => {
    query = args;
    show(content);
  },
  () => recall(query),
);
