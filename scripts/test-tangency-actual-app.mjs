import assert from 'node:assert/strict';

// All source changes below originate from mounted React controls. This function
// never writes localStorage, invokes an engine directly, or mutates React state.
export async function runTangencyAcceptance(h) {
  const {
    cdp,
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
    pressKeyOn,
    installAcceptanceObserver,
    assertOneCorrelatedReadyRequest,
    sketchSourceRevision,
  } = h;

  const storedKey = 'cad-engineer.workspace.v9';
  const sourceOnly = async () => evaluate('localStorage.getItem(' + JSON.stringify(storedKey) + ')');
  const revision = () => sketchSourceRevision();
  const ready = async (label) => waitFor(bodyContains('Document ready from request'), label);
  const ariaSelection = async (...refs) => {
    await clearAllSketchSelections();
    for (const [id, role] of refs) {
      await clickAria('Select ' + id + ' ' + role + ' point');
    }
  };
  const control = async (label) => evaluate(
    '(() => { const el=[...document.querySelectorAll("button")].find(button=>button.textContent.trim()===' +
    JSON.stringify(label) +
    '); return el ? {disabled:el.disabled,title:el.title} : undefined; })()',
  );
  const authored = async (label, references, viaKeyboard = false) => {
    await ariaSelection(...references);
    const available = await control(label);
    assert.ok(available && !available.disabled, label + ': ' + JSON.stringify(available));
    const before = await revision();
    if (viaKeyboard) {
      await pressKeyOn(
        'document.querySelector(".sketch-canvas-container")',
        'interactive XY sketch plane',
        't',
        'KeyT',
        84,
      );
    } else {
      await clickButton(label);
    }
    await waitFor(
      'Number(document.querySelector("[data-testid=\\"sketch-source-revision-evidence\\"]")?.dataset.sourceRevision) === ' +
      String(before + 1),
      'one source transaction for ' + label,
    );
    return latestConstraintId();
  };
  const createArc = async (cx, cy, radius, startDegrees, endDegrees) => {
    await clickButton('Arc');
    await sketchWorldClick(cx, cy, 50);
    await sketchWorldClick(cx + radius, cy, 50);
    await sketchWorldClick(cx, cy + radius, 50);
    const id = await latestHandleEntityId('arc', 'center');
    await ariaSelection([id, 'center']);
    for (const [field, value] of [
      ['center-x', cx],
      ['center-y', cy],
      ['radius', radius],
      ['start-angle', startDegrees],
      ['end-angle', endDegrees],
    ]) {
      await replaceInput('#arc-' + field, value);
    }
    await clickButton('Apply geometry');
    await clearAllSketchSelections();
    return id;
  };
  const source = async () => {
    const snapshot = await workspaceSnapshot();
    assert.equal(snapshot.workspaceVersion, 9);
    assert.equal(snapshot.document.documentVersion, 6);
    return snapshot;
  };
  const assertCapsuleMetrics = async (radius) => {
    const observed = await metrics();
    const area = 12 * radius + Math.PI * radius * radius;
    const perimeter = 12 + 2 * Math.PI * radius;
    assertMetricNear(observed, 'Profile area', area, 1e-6);
    assertMetricNear(observed, 'Boundary perimeter', perimeter, 1e-6);
    assertMetricNear(observed, 'Volume', 2 * area, 1e-6);
    assertMetricNear(observed, 'Surface area', 2 * area + 2 * perimeter, 1e-6);
    assertBoundsNear(observed, [-3 - radius, -radius, 0, 3 + radius, radius, 2], 1e-6);
    assert.equal(observed['Loops / holes'], '1 / 0');
    assert.equal(observed['Closed'], 'Yes');
    assert.equal(observed['Manifold'], 'Yes');
  };

  await runDialogAction(() => clickButton('Clear Workspace'), 'confirm');
  await waitFor(bodyContains('Browser workspace cleared.'), 'cleared isolation source');

  await clickButton('New sketch');
  await clickButton('Line');
  await sketchWorldClick(3, 1, 50);
  await sketchWorldClick(-3, 1, 50);
  const top = await latestHandleEntityId('line', 'start');
  await editExactLine(top, [3, 1, -3, 1]);

  await clickButton('Line');
  await sketchWorldClick(-3, -1, 50);
  await sketchWorldClick(3, -1, 50);
  const bottom = await latestHandleEntityId('line', 'start');
  assert.notEqual(bottom, top);
  await editExactLine(bottom, [-3, -1, 3, -1]);

  const right = await createArc(3, 0, 1, -90, 90);
  const left = await createArc(-3, 0, 1, 90, 270);
  assert.notEqual(right, left);

  // Wrong-kind and detached choices must report why Tangent is unavailable.
  await ariaSelection([top, 'start'], [bottom, 'end']);
  assert.equal((await control('Tangent'))?.disabled, true);
  await ariaSelection([top, 'start'], [right, 'end']);
  const detached = await control('Tangent');
  assert.ok(detached?.disabled);
  assert.match(detached.title, /Coincident/u);
  const unchangedRevision = await revision();
  await clickButton('Tangent');
  assert.equal(await revision(), unchangedRevision, 'Disabled Tangent mutated source.');

  const connections = [
    [[top, 'start'], [right, 'end']],
    [[top, 'end'], [left, 'start']],
    [[bottom, 'start'], [left, 'end']],
    [[bottom, 'end'], [right, 'start']],
  ];
  const coincidenceIds = [];
  for (const pair of connections) {
    coincidenceIds.push(await authored('Coincident', pair));
  }
  assert.equal(new Set(coincidenceIds).size, 4);

  const tangentIds = [];
  for (let index = 0; index < connections.length; index += 1) {
    tangentIds.push(await authored('Tangent', connections[index], index === 0));
  }
  assert.equal(new Set(tangentIds).size, 4);
  await waitFor(
    'document.querySelectorAll("[data-testid=tangent-annotation-evidence]").length === 4',
    'four visible tangent T annotations',
  );
  assert.equal(
    await evaluate('([...document.querySelectorAll("[data-constraint-type=tangent]")].every(el=>el.dataset.text==="T"))'),
    true,
  );

  for (const curve of [right, left]) {
    await authored('Fix point', [[curve, 'center']]);
  }
  for (const line of [top, bottom]) {
    await clearAllSketchSelections();
    await clickAria('Select line entity ' + line);
    assert.equal((await control('Horizontal'))?.disabled, false);
    await clickButton('Horizontal');
  }
  await selectCurveEntities(right, left);
  await clickButton('Equal radius');
  await selectCurveEntities(right);
  await clickButton('Radius');
  const radiusConstraintId = await latestConstraintId();

  await clearAllSketchSelections();
  const sketchBeforeSave = await revision();
  await installAcceptanceObserver();
  await clickButton('Save sketch');
  await ready('capsule sketch source save');
  await waitFor(
    'JSON.parse(localStorage.getItem(' + JSON.stringify(storedKey) + ') ?? "null")?.document?.sketches?.[0]?.constraints?.length === 14',
    'saved four Tangents and four Coincident declarations',
  );
  const saved = await source();
  assert.equal(saved.document.sketches.length, 1);
  const sketchId = saved.document.sketches[0].id;
  assert.equal(saved.document.sketches[0].entities.length, 4);
  assert.equal(saved.document.sketches[0].constraints.filter(c => c.type === 'coincident').length, 4);
  assert.equal(saved.document.sketches[0].constraints.filter(c => c.type === 'tangent').length, 4);
  assert.equal(saved.document.sketches[0].constraints.length, 14);
  assert.equal(new Set(saved.document.sketches[0].constraints.map(c => c.id)).size, 14);
  assert.equal(saved.graph.length, 1);
  assert.ok(sketchBeforeSave > 0);
  const firstReadySequence = await readyRequestSequence();
  assert.ok(Number.isSafeInteger(firstReadySequence));
  const saveEvents = await evaluate('globalThis.__cadAcceptanceEvents');
  assert.deepEqual(
    [...new Set(saveEvents.flatMap(e => [e.loading, e.ready]).filter(Number.isSafeInteger))],
    [firstReadySequence],
    'Saving the capsule sketch triggered more than one protocol-v10 request.',
  );

  await clickButton('Extrude');
  await waitFor(
    'document.querySelector("#new-extrude-sketch")?.value===' + JSON.stringify(sketchId),
    'capsule extrude source',
  );
  await replaceInput('#new-extrude-distance', 2);
  const beforeExtrude = await readyRequestSequence();
  await installAcceptanceObserver();
  await clickButton('Create extrusion');
  await waitFor(bodyContains('Document ready from request ' + (beforeExtrude + 1) + ': 1 bodies'), 'capsule generated-WASM extrude');
  await assertOneCorrelatedReadyRequest(beforeExtrude, 'capsule new-body extrude');
  const extruded = await source();
  assert.equal(extruded.graph.length, 2);
  const feature = extruded.document.features[0];
  assert.equal(feature.operation, 'new-body');
  assert.equal(feature.distance, 2);
  assert.equal(feature.sketchId, sketchId);
  const constraintIds = extruded.document.sketches[0].constraints.map(c => c.id);
  assert.ok(constraintIds.includes(radiusConstraintId));
  await clickButton('Engine mesh');
  await clickNode(feature.name);
  await assertCapsuleMetrics(1);
  const firstPixel = await requestPixelEvidence();
  assert.ok(firstPixel.nonBackgroundPixelCount > 0, 'Capsule did not render in WebGL2.');

  await clickButton('Sketch');
  await loadSketchByName(saved.graph[0].name);
  await clearAllSketchSelections();
  await clickAria('Select constraint ' + radiusConstraintId);
  await waitFor('document.querySelector("#constraint-radial-target")!==null', 'radius target properties');
  const beforeRadius = await readyRequestSequence();
  await installAcceptanceObserver();
  await replaceInput('#constraint-radial-target', 2);
  await clickButton('Apply constraint');
  await waitFor(bodyContains('Document ready from request ' + (beforeRadius + 1) + ': 1 bodies'), 'tangent capsule radius edit');
  await assertOneCorrelatedReadyRequest(beforeRadius, 'radius 1 to 2');
  const enlarged = await source();
  assert.deepEqual(enlarged.document.sketches[0].constraints.map(c => c.id), constraintIds);
  assert.deepEqual(enlarged.document.features, extruded.document.features);
  assert.equal(enlarged.document.sketches[0].constraints.find(c => c.id === radiusConstraintId)?.value, 2);
  // The sketch properties panel deliberately prioritizes the selected radius
  // constraint over body metrics, even when the solid viewport is active.
  // Deselect it through the real UI; this must not author source or reevaluate.
  const beforeMetricSelectionRevision = await revision();
  const beforeMetricSelectionSequence = await readyRequestSequence();
  await clearAllSketchSelections();
  assert.equal(await revision(), beforeMetricSelectionRevision, 'Clearing radius selection changed authored source.');
  assert.equal(await readyRequestSequence(), beforeMetricSelectionSequence, 'Clearing radius selection issued an engine request.');
  await clickButton('Engine mesh');
  await clickNode(feature.name);
  await assertCapsuleMetrics(2);
  const enlargedPixels = await requestPixelEvidence();
  assert.ok(enlargedPixels.nonBackgroundPixelCount > 0);

  await clickButton('Sketch');
  // In a persisted, evaluated sketch, invalid Tangent activation must still
  // consume zero source transactions and issue no protocol-v10 request.
  await ariaSelection([top, 'start'], [bottom, 'end']);
  const invalidLoaded = await control('Tangent');
  assert.ok(invalidLoaded?.disabled);
  const beforeInvalid = await readyRequestSequence();
  const unchangedSource = (await source()).document;
  await clickButton('Tangent');
  assert.equal(await readyRequestSequence(), beforeInvalid);
  assert.deepEqual((await source()).document, unchangedSource);

  await clearAllSketchSelections();
  await clickAria('Select line entity ' + top);
  const beforeConflict = await readyRequestSequence();
  await installAcceptanceObserver();
  await clickButton('Vertical');
  await waitFor(bodyContains('Request ' + (beforeConflict + 1) + ' failed:'), 'atomic contradictory Tangent/horizontal orientation');
  assert.equal(
    await evaluate('document.body.innerText.includes("Document ready from request ' + (beforeConflict + 1) + ':")'),
    false,
  );
  const conflicted = await source();
  assert.equal(conflicted.document.sketches[0].constraints.length, 15);
  assert.equal(conflicted.document.sketches[0].constraints.filter(c => c.type === 'tangent').length, 4);
  await clickButton('Engine mesh');
  const failurePixels = await requestPixelEvidence();
  assert.equal(failurePixels.nonBackgroundPixelCount, 0, 'Failed source retained stale mesh.');

  await clickButton('Sketch');
  await installAcceptanceObserver();
  await keyboardUndo(false);
  await waitFor(bodyContains('Document ready from request ' + (beforeConflict + 2) + ': 1 bodies'), 'single-undo capsule recovery');
  await assertOneCorrelatedReadyRequest(beforeConflict + 1, 'capsule orientation conflict undo');
  const recovered = await source();
  assert.equal(recovered.document.sketches[0].constraints.length, 14);
  assert.deepEqual(recovered.document.sketches[0].constraints.map(c => c.id), constraintIds);
  // A newly authored (then undone) relation may leave a sketch selection
  // behind; the solid metrics panel requires no active sketch selection.
  await clearAllSketchSelections();
  await clickButton('Engine mesh');
  await clickNode(feature.name);
  await assertCapsuleMetrics(2);
  const finalPixels = await requestPixelEvidence();
  assert.ok(finalPixels.nonBackgroundPixelCount > 0);

  const persisted = await sourceOnly();
  assert.ok(persisted);
  assert.ok(!/(?:"mesh"|"solver"|"points"|"evaluation"|"result"|"history"|"pixelEvidence"|"nonBackgroundPixel"|"checksum")\s*:/u.test(persisted));
  const beforeReload = JSON.parse(persisted);
  assert.equal(beforeReload.workspaceVersion, 9);
  assert.equal(beforeReload.document.documentVersion, 6);
  await cdp.send('Page.reload', { ignoreCache: true });
  await waitFor(bodyContains('Document ready from request 1: 1 bodies'), 'one fresh v10 capsule reload');
  assert.equal(await readyRequestSequence(), 1);
  const afterReload = await source();
  assert.deepEqual(afterReload.document, beforeReload.document);
  assert.deepEqual(afterReload.graph, beforeReload.graph);
  assert.equal(await sourceOnly(), persisted);
  await waitFor(bodyContains('Renderer: ready'), 'capsule WebGL2 after source reload');
  const reloadedPixels = await requestPixelEvidence();
  assert.equal(reloadedPixels.nonBackgroundPixelCount, finalPixels.nonBackgroundPixelCount);
  assert.equal(reloadedPixels.checksum, finalPixels.checksum);

  console.log('tangent actual-app: PASS; one line/arc Coincident component per contact; four pointer/keyboard Tangents with visible T, exact 1->2 radius capsule metrics, atomic orientation conflict/undo, and one fresh v10 source-only reload.');
}
