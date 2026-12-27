import assert from "node:assert/strict";

// Mounted production React and generated browser WASM. Authoring uses real DOM
// pointer/keyboard input; evaluation reads observations, never injected source.
export async function runIncidenceAcceptance(h) {
  const {
    cdp,
    pointerClickAt,
    projectSolidWorldPoint,
    evaluate,
    waitFor,
    bodyContains,
    clickButton,
    clickAria,
    clickNode,
    runDialogAction,
    sketchWorldClick,
    latestHandleEntityId,
    latestConstraintId,
    clearAllSketchSelections,
    selectCurveEntities,
    selectLineEntities,
    editExactLine,
    replaceInput,
    workspaceSnapshot,
    readyRequestSequence,
    metrics,
    assertMetricNear,
    assertBoundsNear,
    requestPixelEvidence,
    loadSketchByName,
    keyboardUndo,
    installAcceptanceObserver,
    assertOneCorrelatedReadyRequest,
    radialAnnotationEvidence,
  } = h;
  const ready = async (label) =>
    waitFor(bodyContains("Document ready from request"), label);
  const clear = async () => {
    await runDialogAction(() => clickButton("Clear Workspace"), "confirm");
    await waitFor(
      bodyContains("Browser workspace cleared."),
      "clear stored source",
    );
  };
  const points = async (...refs) => {
    await clearAllSketchSelections();
    for (const [id, role] of refs)
      await clickAria(`Select ${id} ${role} point`);
  };
  const relation = async (type, refs, entity) => {
    await points(...refs);
    if (entity) await clickAria(`Select ${entity[0]} entity ${entity[1]}`);
    await clickButton(type);
    return latestConstraintId();
  };
  const arc = async (cx = 0, cy = 0, radius = 2, start = 0, end = 180) => {
    await clickButton("Arc");
    await sketchWorldClick(cx, cy, 50);
    await sketchWorldClick(cx + radius, cy, 50);
    await sketchWorldClick(cx, cy + radius, 50);
    const id = await latestHandleEntityId("arc", "center");
    await points([id, "center"]);
    for (const [field, value] of [
      ["center-x", cx],
      ["center-y", cy],
      ["radius", radius],
      ["start-angle", start],
      ["end-angle", end],
    ])
      await replaceInput("#arc-" + field, value);
    await clickButton("Apply geometry");
    await clearAllSketchSelections();
    return id;
  };
  const save = async () => {
    const before = await readyRequestSequence();
    await clickButton("Save sketch");
    await ready("saved incidence sketch");
    if (before !== undefined)
      await waitFor(
        bodyContains(`Document ready from request ${before + 1}:`),
        "one save request",
      );
    return (await workspaceSnapshot()).activeSketchId;
  };
  const dof = async () =>
    Number(
      await evaluate(
        `Array.from(document.querySelectorAll('.metrics-grid > div')).find(row=>row.querySelector('dt')?.textContent==='Degrees of freedom')?.querySelector('dd')?.textContent`,
      ),
    );
  const source = async (id) =>
    (await workspaceSnapshot()).document.sketches.find((s) => s.id === id);
  const change = async (id, selector, value, label) => {
    await clearAllSketchSelections();
    await clickAria(`Select constraint ${id}`);
    const before = await readyRequestSequence();
    await installAcceptanceObserver();
    await replaceInput(selector, value);
    await clickButton("Apply constraint");
    await waitFor(
      bodyContains(`Document ready from request ${before + 1}:`),
      label,
    );
    await assertOneCorrelatedReadyRequest(before, label);
  };
  await clear();
  await clickButton("New sketch");
  await clickButton("Line");
  await sketchWorldClick(-2, 0, 50);
  await sketchWorldClick(2, 0, 50);
  const diameter = await latestHandleEntityId("line", "start");
  await editExactLine(diameter, [-2, 0, 2, 0]);
  const curve = await arc();
  await relation("Fix point", [[curve, "center"]]);
  await selectLineEntities(diameter);
  await clickButton("Horizontal");
  const onLine = await relation(
    "Point on line",
    [[curve, "center"]],
    ["line", diameter],
  );
  const firstJoin = await relation("Coincident", [
    [diameter, "end"],
    [curve, "start"],
  ]);
  const secondJoin = await relation("Coincident", [
    [diameter, "start"],
    [curve, "end"],
  ]);
  await selectCurveEntities(curve);
  await clickButton("Radius");
  const radiusId = await latestConstraintId();
  const sketchId = await save();
  assert.equal(await dof(), 0);
  for (const [id, type, text] of [
    [onLine, "point-on-line", "P/L"],
    [firstJoin, "coincident", "C"],
    [secondJoin, "coincident", "C"],
  ])
    assert.deepEqual(await radialAnnotationEvidence(id), {
      constraintId: id,
      type,
      text,
    });
  const authoredD = structuredClone(await source(sketchId));
  await clickButton("Extrude");
  await replaceInput("#new-extrude-distance", 3);
  const beforeExtrude = await readyRequestSequence();
  await installAcceptanceObserver();
  await clickButton("Create extrusion");
  await waitFor(
    bodyContains(`Document ready from request ${beforeExtrude + 1}:`),
    "D-profile extrusion",
  );
  await assertOneCorrelatedReadyRequest(beforeExtrude, "D-profile extrusion");
  const feature = (await workspaceSnapshot()).document.features[0];
  async function dMetrics(r) {
    await clickButton("Sketch");
    await clearAllSketchSelections();
    await clickButton("Engine mesh");
    await clickNode(feature.name);
    await waitFor(bodyContains("Renderer: ready"), "D-profile WebGL2");
    const value = await metrics();
    assertMetricNear(value, "Profile area", (Math.PI * r * r) / 2, 1e-8);
    assertMetricNear(value, "Boundary perimeter", Math.PI * r + 2 * r, 1e-8);
    assertMetricNear(value, "Volume", (3 * Math.PI * r * r) / 2, 1e-8);
    assertMetricNear(
      value,
      "Surface area",
      Math.PI * r * r + 3 * (Math.PI * r + 2 * r),
      1e-8,
    );
    assertBoundsNear(value, [-r, 0, 0, r, r, 3], 1e-8);
    assert.equal(value["Loops / holes"], "1 / 0");
    assert.equal(value["Lines / arcs / circles"], "1 / 1 / 0");
    assert.equal(value.Closed, "Yes");
    assert.equal(value.Manifold, "Yes");
    assert.ok(Number.parseInt(value.Triangles, 10) > 0);
    assert.equal(value["Stable body"], feature.id);
    assert.equal(value["Applied history"], feature.id);
    const solved = await source(sketchId);
    assert.deepEqual(
      solved.entities.map((entity) => entity.id),
      authoredD.entities.map((entity) => entity.id),
    );
    const solvedLine = solved.entities.find((entity) => entity.id === diameter);
    const solvedArc = solved.entities.find((entity) => entity.id === curve);
    assert.deepEqual(solvedArc.center, { x: 0, y: 0 });
    assert.equal(solvedArc.radius, r);
    for (const [actual, expected] of [
      [solvedLine.start.x, -r],
      [solvedLine.start.y, 0],
      [solvedLine.end.x, r],
      [solvedLine.end.y, 0],
      [r * Math.cos(solvedArc.startAngle), r],
      [r * Math.sin(solvedArc.startAngle), 0],
      [r * Math.cos(solvedArc.endAngle), -r],
      [r * Math.sin(solvedArc.endAngle), 0],
      [solvedArc.endAngle - solvedArc.startAngle, Math.PI],
    ])
      assert.ok(Math.abs(actual - expected) < 1e-8);
    assert.deepEqual((await workspaceSnapshot()).document.features, [feature]);
    if (r === 2) await clickAria("Fit selected body");
    await clickNode(solved.name);
    assert.equal((await workspaceSnapshot()).selectedBodyId, undefined);
    await pointerClickAt(await projectSolidWorldPoint([0, r / 2, 3]));
    await waitFor(
      `(() => { const snapshot = JSON.parse(localStorage.getItem('cad-engineer.workspace.v9')); const button = [...document.querySelectorAll('button')].find(candidate => candidate.querySelector('.feature-name')?.textContent === ${JSON.stringify(feature.name)}); return snapshot.selectedBodyId === ${JSON.stringify(feature.id)} && snapshot.selectedNodeId === ${JSON.stringify(feature.id)} && button?.getAttribute('aria-pressed') === 'true'; })()`,
      "incidence D-profile viewport picking and tree synchronization",
    );
    const pixels = await requestPixelEvidence();
    assert.ok(pixels.nonBackgroundPixelCount > 0);
    return { metrics: value, pixels };
  }
  const r2 = await dMetrics(2);
  await loadSketchByName((await source(sketchId)).name);
  await change(
    radiusId,
    "#constraint-radial-target",
    3,
    "D-profile radius rebuild",
  );
  const r3 = await dMetrics(3);
  const resizedD = await source(sketchId);
  assert.deepEqual(
    resizedD.constraints,
    authoredD.constraints.map((constraint) =>
      constraint.id === radiusId ? { ...constraint, value: 3 } : constraint,
    ),
  );
  assert.notEqual(r2.pixels.checksum, r3.pixels.checksum);
  assert.equal((await workspaceSnapshot()).document.features[0].id, feature.id);
  await loadSketchByName((await source(sketchId)).name);
  await relation("Distance", [
    [curve, "start"],
    [curve, "end"],
  ]);
  const endpointDistance = await latestConstraintId();
  await ready("arc endpoint distance");
  assert.ok(
    Math.abs(
      (await source(sketchId)).constraints.find(
        (c) => c.id === endpointDistance,
      ).value - 6,
    ) < 1e-8,
  );
  await relation("Fix point", [[curve, "start"]]);
  await ready("arc start fixed");
  await relation("Fix point", [[diameter, "end"]]);
  const endpointFixed = await latestConstraintId();
  await ready("arc endpoint fixed");
  const solvedBeforeConflict = await source(sketchId);
  const beforeConflict = await readyRequestSequence();
  await replaceInput("#constraint-fixed-x", 4);
  await clickButton("Apply constraint");
  await waitFor(
    bodyContains(`Request ${beforeConflict + 1} failed: solver-conflicting`),
    "atomic endpoint conflict",
  );
  const conflictEvidence = await evaluate(
    `Array.from(document.querySelectorAll('.structured-error')).map(element => element.textContent).join(' ')`,
  );
  assert.ok(
    conflictEvidence.includes(endpointFixed),
    "The structured conflict must identify its constraint.",
  );
  assert.ok(
    conflictEvidence.includes(diameter) && /end/i.test(conflictEvidence),
    "The structured conflict must identify the line end in the coincidence component.",
  );
  const failed = await source(sketchId);
  assert.equal(
    failed.constraints.find((c) => c.id === endpointFixed).position.x,
    4,
  );
  assert.deepEqual(failed.entities, solvedBeforeConflict.entities);
  await clickButton("Engine mesh");
  assert.equal((await requestPixelEvidence()).nonBackgroundPixelCount, 0);
  await clickButton("Sketch");
  await installAcceptanceObserver();
  await keyboardUndo(false);
  await waitFor(
    bodyContains(`Document ready from request ${beforeConflict + 2}:`),
    "one-request endpoint undo",
  );
  await assertOneCorrelatedReadyRequest(
    beforeConflict + 1,
    "endpoint conflict undo",
  );
  assert.deepEqual(
    (await source(sketchId)).entities,
    solvedBeforeConflict.entities,
  );
  await dMetrics(3);
  console.log(
    "incidence D-profile: r2 area 2pi / perimeter 2pi+4 / volume 6pi / surface 10pi+12; r3 area 4.5pi / perimeter 3pi+6 / volume 13.5pi / surface 18pi+18; tolerance 1e-8; DOF 0; closed/manifold mesh, viewport/tree picking, stable IDs/body lineage, arc distance/fixed, atomic conflict, scene clear and one-request undo passed",
  );
  await clickButton("Sketch");
  await clickButton("New sketch");
  await clickButton("Circle");
  await sketchWorldClick(0, 0, 50);
  await sketchWorldClick(2, 0, 50);
  const circle = await latestHandleEntityId("circle", "center");
  await points([circle, "center"]);
  await replaceInput("#circle-center-x", 0);
  await replaceInput("#circle-center-y", 0);
  await replaceInput("#circle-radius", 2);
  await clickButton("Apply geometry");
  await clickButton("Line");
  await sketchWorldClick(0, 0, 50);
  await sketchWorldClick(1, 1, 50);
  const spoke = await latestHandleEntityId("line", "start");
  await editExactLine(spoke, [0, 0, 1, 1]);
  await relation("Fix point", [[circle, "center"]]);
  await relation("Coincident", [
    [circle, "center"],
    [spoke, "start"],
  ]);
  await selectCurveEntities(circle);
  await clickButton("Radius");
  const circleRadius = await latestConstraintId();
  const pointCircle = await relation(
    "Point on circle",
    [[spoke, "end"]],
    ["circle", circle],
  );
  const circleSketch = await save();
  assert.equal(await dof(), 1);
  assert.deepEqual(await radialAnnotationEvidence(pointCircle), {
    constraintId: pointCircle,
    type: "point-on-circle",
    text: "P/C",
  });
  await change(
    circleRadius,
    "#constraint-radial-target",
    3,
    "point-on-circle radius rebuild",
  );
  assert.equal(await dof(), 1);
  const circleSource = await source(circleSketch);
  const solvedCircle = circleSource.entities.find((e) => e.id === circle);
  const solvedLine = circleSource.entities.find((e) => e.id === spoke);
  assert.ok(
    Math.abs(
      Math.hypot(
        solvedLine.end.x - solvedCircle.center.x,
        solvedLine.end.y - solvedCircle.center.y,
      ) - 3,
    ) < 1e-8,
  );
  console.log(
    "point-on-circle: fixed center/radius, coincident spoke start; radius 2 -> 3 follows the circle with remaining DOF 1",
  );
  // 32 arcs attain 96 handles, 32 scalars, 224 variables and 64 intrinsic rows.
  // Endpoint distances keep radius edits a coupled nonlinear workload.
  await clickButton("New sketch");
  const radii = [];
  for (let i = 0; i < 32; i++) {
    const id = await arc(0, 0, 1, 0, 90);
    await relation("Fix point", [[id, "center"]]);
    await relation("Distance", [
      [id, "start"],
      [id, "end"],
    ]);
    await selectCurveEntities(id);
    await clickButton("Radius");
    radii.push(await latestConstraintId());
    if ((i + 1) % 8 === 0)
      console.log(
        `incidence workload authored ${i + 1}/32 arcs using production controls`,
      );
  }
  const nearId = await save();
  const before = await readyRequestSequence();
  const begin = Date.now();
  await change(
    radii[31],
    "#constraint-radial-target",
    2,
    "supported-size coupled solve",
  );
  const elapsed = Date.now() - begin;
  assert.equal(await readyRequestSequence(), before + 1);
  assert.equal(await dof(), 32);
  const diagnosticValues = await evaluate(
    `Object.fromEntries(Array.from(document.querySelectorAll('.metrics-grid > div')).map(row=>[row.querySelector('dt')?.textContent,Number(row.querySelector('dd')?.textContent)]))`,
  );
  for (const [key, value] of [
    ["Point handles", 96],
    ["Radius groups", 32],
    ["Intrinsic equations", 64],
    ["User equations", 128],
    ["Solver variables", 224],
  ])
    assert.equal(diagnosticValues[key], value, key);
  assert.ok(elapsed < 10000, `Supported workload took ${elapsed}ms`);
  const near = await source(nearId);
  assert.equal(near.entities.length, 32);
  assert.equal(near.constraints.length, 96);
  assert.equal(near.entities[31].radius, 2);
  console.log(
    `supported workload: 96 handles, 32 scalar groups, 64 intrinsic equations, 128 user equations, 224 variables; nonlinear radius edit completed in ${elapsed}ms including DOM input and response correlation; DOF 32`,
  );
  await loadSketchByName((await source(sketchId)).name);
  await clearAllSketchSelections();
  await clickButton("Engine mesh");
  await clickNode(feature.name);
  const final = await workspaceSnapshot();
  const finalDocument = structuredClone(final.document);
  const finalPixels = await requestPixelEvidence();
  await cdp.send("Page.reload", { ignoreCache: true });
  await waitFor(
    bodyContains("Document ready from request 1: 1 bodies"),
    "source-only v9 fresh protocol-v10 reload",
  );
  await waitFor(bodyContains("Renderer: ready"), "reloaded WebGL2");
  assert.equal(await readyRequestSequence(), 1);
  const reloaded = await workspaceSnapshot();
  assert.equal(reloaded.workspaceVersion, 9);
  assert.equal(reloaded.document.documentVersion, 6);
  assert.deepEqual(reloaded.document, finalDocument);
  assert.deepEqual(
    reloaded,
    final,
    "Source, graph, selection, visibility, allocators and cameras changed on fresh reload.",
  );
  assert.ok(
    !/(?:"mesh"|"solver"|"points"|"evaluation"|"history")\s*:/.test(
      JSON.stringify(reloaded.document),
    ),
  );
  const pixels = await requestPixelEvidence();
  assert.ok(pixels.nonBackgroundPixelCount > 0);
  assert.equal(pixels.checksum, finalPixels.checksum);
  console.log(
    "incidence persistence: source-only v9 reload used exactly one fresh v10 request; topology, solved source, lineage and rendered D-profile survived",
  );
}
