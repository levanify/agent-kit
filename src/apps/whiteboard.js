let state,
  selected,
  zoom = 1,
  ox = 18,
  oy = 18,
  after = 0,
  lastChange,
  canvas;
const board = () => ({ board: args.board });
const read = () => data("whiteboard_read_board", { ...args, after });
async function refresh() {
  await display(await read());
}
async function edit(change, says) {
  const result = await data("whiteboard_edit_board", {
    ...board(),
    revision: state.revision,
    edits: [change],
    says,
    changeId: crypto.randomUUID(),
  });
  lastChange = result.change;
  dirty = false;
  await refresh();
}
async function display(snapshot) {
  state = snapshot;
  const writable = state.mayEdit && args.version == null;
  heading.textContent = state.title;
  const editor = node("div");
  canvas = node("div");
  canvas.id = "canvas";
  const controls = row();
  const activeFrame = () => state.frames.find((f) => f.id === selected);
  const shapes = new Map();
  const picture = node("img");
  picture.style.position = "absolute";
  picture.style.pointerEvents = "none";
  picture.alt = "Board preview";
  canvas.append(picture);
  let area;
  function place() {
    if (area)
      Object.assign(picture.style, {
        left: area.x * zoom + ox + "px",
        top: area.y * zoom + oy + "px",
        width: area.width * zoom + "px",
        height: area.height * zoom + "px",
      });
    for (const [frame, element] of shapes) {
      element.setAttribute("aria-pressed", String(selected === frame.id));
      Object.assign(element.style, {
        left: frame.x * zoom + ox + "px",
        top: frame.y * zoom + oy + "px",
        width: frame.width * zoom + "px",
        height: frame.height * zoom + "px",
      });
      if (area) {
        element.style.background = "transparent";
        element.style.color = "transparent";
        element.style.borderColor = "transparent";
      }
    }
  }
  function choose(id) {
    selected = id;
    place();
    const frame = activeFrame();
    editor.replaceChildren();
    if (!frame) return;
    context({
      product: "whiteboard",
      ...board(),
      frame: id,
      revision: state.revision,
    });
    if (!writable) return;
    const label = input("Frame text", frame.label || "");
    label.oninput = () => (dirty = true);
    editor.append(
      row(
        label,
        button(
          "Save text",
          () =>
            edit(
              { edit: "renameFrame", id, label: label.value },
              "Changed frame text",
            ),
          "main",
        ),
      ),
    );
  }
  function drag(e, onMove, onEnd) {
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    el.onpointermove = (move) =>
      onMove(move.clientX - e.clientX, move.clientY - e.clientY);
    el.onpointercancel = () => {
      el.onpointermove = null;
      place();
    };
    el.onpointerup = (up) => {
      el.onpointermove = null;
      onEnd?.(up.clientX - e.clientX, up.clientY - e.clientY);
    };
  }
  canvas.onpointerdown = (e) => {
    if (e.target !== canvas) return;
    const x = ox,
      y = oy;
    drag(e, (dx, dy) => {
      ox = x + dx;
      oy = y + dy;
      place();
    });
  };
  for (const f of state.frames) {
    if (f.outOfSight) continue;
    const element = node("button", f.label || "Frame");
    element.setAttribute("aria-label", "Frame " + (f.label || f.id));
    element.onkeydown = (e) => {
      if (e.key === "Enter" || e.key === " ") choose(f.id);
      if (
        writable &&
        ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)
      ) {
        e.preventDefault();
        run(() =>
          edit(
            {
              edit: "moveFrame",
              id: f.id,
              x:
                f.x +
                (e.key === "ArrowLeft" ? -10 : e.key === "ArrowRight" ? 10 : 0),
              y:
                f.y +
                (e.key === "ArrowUp" ? -10 : e.key === "ArrowDown" ? 10 : 0),
            },
            "Moved frame",
          ),
        );
      }
    };
    element.onpointerdown = (e) => {
      choose(f.id);
      if (!writable) return;
      drag(
        e,
        (x, y) => {
          element.style.transform = "translate(" + x + "px," + y + "px)";
        },
        (dx, dy) => {
          element.style.transform = "";
          if (Math.abs(dx) + Math.abs(dy) > 4)
            run(() =>
              edit(
                {
                  edit: "moveFrame",
                  id: f.id,
                  x: Math.round(f.x + dx / zoom),
                  y: Math.round(f.y + dy / zoom),
                },
                "Moved frame",
              ),
            );
        },
      );
    };
    shapes.set(f, element);
    canvas.append(element);
  }
  if (shapes.size)
    controls.append(
      select(
        "Frames",
        Array.from(shapes.keys(), (f) => ({ id: f.id, name: f.label || f.id })),
        selected,
        (id) => {
          choose(id);
          const f = activeFrame();
          ox = 30 - f.x * zoom;
          oy = 30 - f.y * zoom;
          place();
        },
      ),
    );
  controls.append(
    button("Zoom out", () => {
      zoom = Math.max(0.05, zoom / 1.25);
      place();
    }),
    button("Zoom in", () => {
      zoom = Math.min(6, zoom * 1.25);
      place();
    }),
  );
  if (after)
    controls.append(
      button("Previous", () => {
        after = Math.max(0, after - 200);
        return refresh();
      }),
    );
  if (state.next != null)
    controls.append(
      button("Next", () => {
        after = state.next;
        return refresh();
      }),
    );
  if (lastChange && writable)
    controls.append(
      button("Undo", async () => {
        await data("whiteboard_undo_change", {
          ...board(),
          change: lastChange,
          changeId: crypto.randomUUID(),
        });
        lastChange = null;
        await refresh();
      }),
    );
  work.replaceChildren(controls, editor, canvas);
  say(
    "Revision " +
      state.revision +
      " · " +
      state.yourRole +
      (writable ? " · Drag a frame or select it to edit." : ""),
  );
  place();
  if (selected) choose(selected);
  if (!shapes.size && !state.connectors.length) return;
  const result = await request("tools/call", {
    name: "whiteboard_look_at_board",
    arguments: {
      ...board(),
      size: 1400,
      ...(args.version != null ? { version: args.version } : {}),
    },
  });
  const details = JSON.parse(unpack(result));
  if (details.revision !== state.revision) return;
  const image = result.content.find(
    (c) => c.type === "image" && c.mimeType === "image/png",
  );
  if (image) {
    picture.onload = () => {
      area = details.region;
      if (!selected && zoom === 1 && ox === 18 && oy === 18) {
        zoom = Math.min(
          1,
          (canvas.clientWidth - 36) / area.width,
          (canvas.clientHeight - 36) / area.height,
        );
        ox = 18 - area.x * zoom;
        oy = 18 - area.y * zoom;
      }
      place();
    };
    picture.src = "data:image/png;base64," + image.data;
  }
}
boot(async (text) => {
  after = args.after ?? 0;
  await display(JSON.parse(text));
  if (args.version == null)
    watch(async () => {
      const now = await read();
      if (
        now.revision !== state.revision ||
        now.mayEdit !== state.mayEdit ||
        now.yourRole !== state.yourRole
      )
        await display(now);
    });
}, refresh);
