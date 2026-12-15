// The moving card is the actual button. Only the landing slot is temporary.
// Hit testing uses layout positions, independent of the in-flight animations.
const motion = matchMedia("(prefers-reduced-motion: reduce)");
const duration = 165;
const shifts = new WeakMap();
const easing = "cubic-bezier(.18,.74,.23,1)";

function animateLayout(board, change) {
  if (motion.matches) {
    change();
    return Promise.resolve();
  }
  const items = [...board.querySelectorAll(".team-member,.team-target,.team-gap,.team-complete")];
  const before = items.map(item => item.getBoundingClientRect());
  change();
  for (const item of items) shifts.get(item)?.cancel();
  const after = items.map(item => item.getBoundingClientRect());
  const animations = [];
  items.forEach((item, i) => {
    if (item.classList.contains("team-flying")) return;
    const dx = before[i].left - after[i].left, dy = before[i].top - after[i].top;
    if (Math.abs(dx) + Math.abs(dy) < 1) return;
    const a = item.animate([
      {transform:`translate3d(${dx}px,${dy}px,0)`},
      {transform:"translate3d(0,0,0)"}
    ], {id:"team-shift", duration, easing});
    shifts.set(item, a);
    animations.push(a.finished.catch(() => {}).finally(() => {
      if (shifts.get(item) === a) shifts.delete(item);
    }));
  });
  return Promise.all(animations);
}

function readColumns(board, button) {
  return [...board.querySelectorAll(".team-card")].map(card => {
    const stack = card.querySelector(".team-stack");
    const rows = [...stack.children].filter(row => row !== button);
    const style = getComputedStyle(stack);
    const grid = style.display === "grid" && style.gridTemplateColumns !== "none" ? {
      columns:style.gridTemplateColumns.trim().split(/\s+/).length,
      gapX:parseFloat(style.columnGap) || 0,
      gapY:parseFloat(style.rowGap) || 0
    } : null;
    return {
      card, stack, rows, grid, id:card.dataset.team,
      name:card.querySelector("h3").textContent,
      heights:rows.map(row => row.getBoundingClientRect().height)
    };
  });
}

// Equal-sized tiles keep the same cell coordinates when the preview opens.
// Count the cell under the pointer as the final position, even across rows.
function gridDestination(col, rect, x, y, height, full) {
  const {columns, gapX, gapY} = col.grid;
  const left = x - rect.left, top = y - rect.top;
  if (top < 0) return full ? null : {col,index:0};
  if (top >= rect.height) return full ? null : {col,index:col.rows.length};
  if (full && (left < 0 || left >= rect.width)) return null;
  const pitch = (rect.width + gapX) / columns;
  const column = Math.max(0, Math.min(columns-1, Math.floor((left + gapX/2) / pitch)));
  const row = Math.floor((top + gapY/2) / (height + gapY));
  const index = row * columns + column;
  if (full) return col.rows[index] ? {col,index,swap:col.rows[index]} : null;
  return {col,index:Math.min(index,col.rows.length)};
}

function lift(board, button, down, {capacity, commit, previewCounts}) {
  const columns = readColumns(board, button);
  const source = columns.find(col => col.stack === button.parentNode);
  const origin = [...source.stack.children].indexOf(button);
  const box = button.getBoundingClientRect();
  const slot = document.createElement("div");
  slot.className = "team-insert";
  slot.setAttribute("aria-hidden","true");
  let preview = null;
  const pixel = value => Math.round(value * devicePixelRatio) / devicePixelRatio;
  function counts(col) {
    const ids = [...col.stack.children].map(row => row === slot ? button.dataset.member : row.dataset.member);
    previewCounts(col.card, ids);
  }

  function follow(x, y) {
    const left = Math.min(innerWidth-box.width-4, Math.max(4, box.left + x-down.x));
    const top = Math.min(innerHeight-box.height-5, Math.max(30, box.top + y-down.y-10));
    button.style.transform = `translate3d(${pixel(left)}px,${pixel(top)}px,0)`;
  }

  board.style.minHeight = board.offsetHeight + "px";
  // Removing the only tile in the last row must not move the team below
  // the pointer back and forth when previewing a swap.
  if (source.grid) source.card.style.minHeight = source.card.getBoundingClientRect().height + "px";
  board.classList.add("team-dragging");
  source.card.classList.add("team-origin");
  animateLayout(board, () => {
    button.style.width = box.width + "px";
    button.style.height = box.height + "px";
    button.classList.add("team-flying");
    board.append(button);
    follow(down.x, down.y);
    counts(source);
  });

  function destination(x, y) {
    const col = columns.find(({card}) => {
      const rect = card.getBoundingClientRect();
      return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    });
    if (!col) return null;
    const rect = col.stack.getBoundingClientRect();
    const full = col.id !== "reserve" && col.rows.length >= capacity;
    if (col.grid) {
      const target = gridDestination(col, rect, x, y, box.height, full);
      return col === source && target?.index === origin ? null : target;
    }
    const local = y - rect.top;
    // Avoid reopening the original space while the pointer leaves that row.
    if (col === source && Math.abs(y+scrollY-down.pageY) < box.height*.42) return null;
    let top = 0;
    for (let i = 0; i < col.rows.length; i++) {
      const height = col.heights[i];
      if (full) {
        if (local >= top && local < top+height) return {col,index:i,swap:col.rows[i]};
      } else {
        // Leave the current gap open until the pointer crosses its neighbour.
        if (preview?.col === col && preview.index === i) top += box.height;
        if (local < top+height/2) return col === source && i === origin ? null : {col,index:i};
      }
      top += height;
    }
    if (full || (col === source && origin === col.rows.length)) return null;
    return {col,index:col.rows.length};
  }

  function clearPreview() {
    if (!preview) return;
    const {col,swap} = preview;
    col.card.classList.remove("team-receiving");
    if (swap) {
      swap.classList.remove("team-exchange");
      slot.replaceWith(swap);
    } else slot.remove();
    if (col !== source) counts(col);
  }

  function update(x, y) {
    follow(x, y);
    const next = destination(x, y);
    if (next?.col === preview?.col && next?.index === preview?.index) return;
    animateLayout(board, () => {
      clearPreview();
      preview = next;
      if (!next) {
        delete button.dataset.landing;
        counts(source);
        return;
      }
      const {col,index,swap} = next;
      col.card.classList.add("team-receiving");
      slot.style.height = (swap ? col.heights[index] : box.height) + "px";
      if (swap) {
        swap.replaceWith(slot);
        source.stack.insertBefore(swap, source.rows[origin] || null);
        swap.classList.add("team-exchange");
        button.dataset.landing = "与 " + swap.querySelector("b").textContent + " 互换";
      } else {
        col.stack.insertBefore(slot, col.rows[index] || null);
        button.dataset.landing = `${col.name}，第 ${index+1} 位`;
      }
      counts(source);
      if (col !== source) counts(col);
    });
  }

  async function finish(cancelled) {
    const drop = !cancelled && preview;
    board.classList.add("team-settling");
    const landed = animateLayout(board, () => {
      if (drop) {
        drop.swap?.classList.remove("team-exchange");
        slot.replaceWith(button);
      } else {
        clearPreview();
        source.stack.insertBefore(button,source.rows[origin] || null);
      }
      counts(source);
      button.classList.remove("team-flying");
      delete button.dataset.landing;
      button.style.removeProperty("width");
      button.style.removeProperty("height");
      button.style.removeProperty("transform");
    });
    try {
      if (!drop) return await landed;
      const ok = await commit({
        id:button.dataset.member, teamId:drop.col.id, index:drop.index,
        otherId:drop.swap?.dataset.member
      }, landed);
      if (!ok && board.isConnected) {
        await landed;
        await animateLayout(board, () => {
          if (drop.swap) button.replaceWith(drop.swap);
          source.stack.insertBefore(button,source.rows[origin] || null);
          counts(source);
          counts(drop.col);
        });
      }
    } finally {
      source.card.classList.remove("team-origin");
      if (source.grid) source.card.style.removeProperty("min-height");
      if (drop) drop.col.card.classList.remove("team-receiving");
      board.style.removeProperty("min-height");
      board.classList.remove("team-dragging","team-settling");
    }
  }

  return {update,finish};
}

export function enableTeamDrag(board, config) {
  let tracking = false;
  board.addEventListener("pointerdown", down => {
    const button = down.target.closest("button.team-member");
    if (!button || tracking || !down.isPrimary || down.button !== 0 ||
        board.classList.contains("team-settling") || board.closest('[aria-busy="true"]')) return;
    if (down.pointerType === "touch" && !down.target.closest(".team-grip")) return;

    const controller = new AbortController();
    const options = {signal:controller.signal};
    tracking = true;
    let x = down.clientX, y = down.clientY, frame = 0, drag = null, dirty = true;
    let last = performance.now(), scrollRemainder = 0;

    function draw(now) {
      if (!board.isConnected) return stop(true);
      const edge = Math.min(76, innerHeight/6);
      const pressure = Math.max(-1,Math.min(1,(y < edge ? y-edge : Math.max(0,y-innerHeight+edge))/edge));
      if (pressure && x >= 0 && x <= innerWidth) {
        const elapsed = Math.max(0, Math.min(32, now-last));
        const distance = scrollRemainder + pressure * Math.abs(pressure) * elapsed * 1.1;
        const amount = Math.trunc(distance);
        scrollRemainder = distance - amount;
        const previous = scrollY;
        if (amount) window.scrollBy(0,amount);
        if (previous !== scrollY) dirty = true;
      } else scrollRemainder = 0;
      last = now;
      if (dirty) {
        drag.update(x,y);
        dirty = false;
      }
      frame = requestAnimationFrame(draw);
    }

    function stop(cancelled) {
      controller.abort();
      tracking = false;
      if (!drag) return;
      cancelAnimationFrame(frame);
      if (board.hasPointerCapture(down.pointerId)) board.releasePointerCapture(down.pointerId);
      if (!cancelled) drag.update(x,y);
      drag.finish(cancelled);
    }

    window.addEventListener("pointermove", ev => {
      if (ev.pointerId !== down.pointerId) return;
      x = ev.clientX;
      y = ev.clientY;
      if (!drag) {
        if (Math.hypot(x-down.clientX,y-down.clientY) < 6) return;
        if (!button.isConnected) return stop(true);
        board.setPointerCapture(down.pointerId);
        drag = lift(board,button,down,config);
        frame = requestAnimationFrame(draw);
      }
      dirty = true;
    }, options);
    window.addEventListener("pointerup", ev => {
      if (ev.pointerId !== down.pointerId) return;
      x = ev.clientX;
      y = ev.clientY;
      stop(false);
    }, options);
    window.addEventListener("pointercancel", ev => {
      if (ev.pointerId === down.pointerId) stop(true);
    }, options);
    board.addEventListener("lostpointercapture", ev => {
      if (ev.target === board && ev.pointerId === down.pointerId) stop(true);
    }, options);
    window.addEventListener("scroll", () => {dirty = true;}, options);
    window.addEventListener("keydown", ev => {
      if (ev.key === "Escape") stop(true);
    }, options);
    for (const event of ["blur","pagehide","resize","popstate"]) {
      window.addEventListener(event, () => stop(true), options);
    }
  });
}
