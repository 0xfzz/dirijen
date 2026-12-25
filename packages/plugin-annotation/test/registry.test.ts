import assert from 'node:assert/strict';
import { test } from 'node:test';
import { drawMark, markIsMeaningful, markTypeLabel } from '../src/editor-helpers.ts';
import {
  type AnnotationAttachment,
  type AnnotationMark,
  type AnnotationMarkBase,
  type AnnotationMarkKindSpec,
  type AnnotationPoint,
  type AnnotationSnapshot,
  type AnnotationSurfaceAdapter,
  annotationMarkBounds,
  clampAnnotationPoint,
  createAnnotationMark,
  describeAnnotationMark,
  hitTestAnnotationMarks,
  MARK_KIND_SPECS,
  normalizeAnnotationMark,
  registerAnnotationMarkKind,
  renderAnnotationContext,
  resizeAnnotationMark,
  translateAnnotationMark,
} from '../src/index.ts';

interface DiamondMark extends AnnotationMarkBase {
  readonly type: 'diamond';
  readonly center: AnnotationPoint;
  readonly radius: number;
}

const diamondSpec: AnnotationMarkKindSpec<DiamondMark> = {
  type: 'diamond',
  label: 'Diamond',
  normalize(mark, image) {
    return { ...mark, center: clampAnnotationPoint(mark.center, image) };
  },
  bounds(mark) {
    return {
      x: mark.center.x - mark.radius,
      y: mark.center.y - mark.radius,
      width: mark.radius * 2,
      height: mark.radius * 2,
    };
  },
  hitTest(mark, point, slack) {
    return Math.abs(point.x - mark.center.x) + Math.abs(point.y - mark.center.y) <= mark.radius + slack;
  },
  translate(mark, dx, dy) {
    return { ...mark, center: { x: mark.center.x + dx, y: mark.center.y + dy } };
  },
  attrs(mark) {
    return {
      center: `${mark.center.x},${mark.center.y}`,
      radius: String(mark.radius),
    };
  },
  describe(mark) {
    return `Diamond at ${mark.center.x},${mark.center.y} r=${mark.radius}`;
  },
  draw(ctx, mark) {
    const { center, radius } = mark;
    ctx.beginPath();
    ctx.moveTo(center.x, center.y - radius);
    ctx.lineTo(center.x + radius, center.y);
    ctx.lineTo(center.x, center.y + radius);
    ctx.lineTo(center.x - radius, center.y);
    ctx.stroke();
  },
  meaningful(mark) {
    return mark.radius > 1;
  },
  create(input) {
    return {
      id: input.id,
      type: 'diamond',
      center: input.point,
      radius: 10,
      color: input.color,
      strokeWidth: input.strokeWidth,
    };
  },
  resize(mark, input) {
    return {
      ...mark,
      radius: Math.max(1, Math.hypot(input.point.x - input.start.x, input.point.y - input.start.y)),
    };
  },
};

const diamondMark = {
  id: 'd1',
  type: 'diamond',
  center: { x: 120, y: 90 },
  radius: 20,
  color: 'purple',
  strokeWidth: 3,
  note: 'focus',
} as unknown as AnnotationMark;

test('synthetic mark kinds registered in MARK_KIND_SPECS work across geometry, serialization, and draw', () => {
  const unregister = registerAnnotationMarkKind(diamondSpec);
  try {
    assert.equal(MARK_KIND_SPECS['diamond'], diamondSpec);

    const normalized = normalizeAnnotationMark(
      { ...(diamondMark as unknown as DiamondMark), center: { x: -5, y: 105 } } as unknown as AnnotationMark,
      { width: 100, height: 100 },
    ) as unknown as DiamondMark;
    assert.deepEqual(normalized.center, { x: 0, y: 100 });
    assert.equal(normalized.strokeWidth, 3);

    assert.deepEqual(annotationMarkBounds(diamondMark), { x: 100, y: 70, width: 40, height: 40 });
    assert.equal(hitTestAnnotationMarks([diamondMark], { x: 130, y: 100 })?.id, 'd1');
    assert.equal(hitTestAnnotationMarks([diamondMark], { x: 200, y: 200 }), null);

    const moved = translateAnnotationMark(diamondMark, 5, -5) as unknown as DiamondMark;
    assert.deepEqual(moved.center, { x: 125, y: 85 });

    assert.equal(describeAnnotationMark(diamondMark), 'Diamond at 120,90 r=20');
    assert.equal(markTypeLabel('diamond'), 'Diamond');
    assert.equal(markIsMeaningful(diamondMark), true);
    assert.equal(
      markIsMeaningful({
        ...(diamondMark as unknown as DiamondMark),
        radius: 1,
      } as unknown as AnnotationMark),
      false,
    );

    const attachment: AnnotationAttachment = {
      id: 'att_123',
      name: 'demo.png',
      mediaType: 'image/png',
      size: 10,
      path: '.ansambel/attachments/att_123-demo.png',
      uri: 'file:///workspace/.ansambel/attachments/att_123-demo.png',
    };
    const snapshot: AnnotationSnapshot<{ readonly capturedAt: number }, 'demo'> = {
      surface: 'demo',
      target: { capturedAt: 1700000000000 },
      image: { width: 200, height: 200 },
      marks: [diamondMark],
    };
    const adapter: AnnotationSurfaceAdapter<{ readonly capturedAt: number }> = {
      label: 'Demo',
      capturedAt: (target) => target.capturedAt,
      promptAttributes: () => ({}),
    };
    const rendered = renderAnnotationContext(snapshot, attachment, adapter);
    assert.ok(rendered.includes('type="diamond"'));
    assert.ok(rendered.includes('color="purple"'));
    assert.ok(rendered.includes('stroke-width="3"'));
    assert.ok(rendered.includes('note="focus"'));
    assert.ok(rendered.includes('center="120,90"'));
    assert.ok(rendered.includes('radius="20"'));

    const calls: string[] = [];
    const fakeContext = {
      strokeStyle: '',
      fillStyle: '',
      lineWidth: 0,
      lineCap: '',
      lineJoin: '',
      font: '',
      textBaseline: '',
      save() {
        calls.push('save');
      },
      restore() {
        calls.push('restore');
      },
      beginPath() {
        calls.push('beginPath');
      },
      moveTo(x: number, y: number) {
        calls.push(`moveTo:${x},${y}`);
      },
      lineTo(x: number, y: number) {
        calls.push(`lineTo:${x},${y}`);
      },
      stroke() {
        calls.push('stroke');
      },
      strokeRect() {},
      ellipse() {},
      fillText() {},
    } as unknown as CanvasRenderingContext2D;
    drawMark(fakeContext, { width: 200, height: 200 }, diamondMark, false, {
      resolve: () => '#a855f7',
    });
    assert.deepEqual(calls, [
      'save',
      'beginPath',
      'moveTo:120,70',
      'lineTo:140,90',
      'lineTo:120,110',
      'lineTo:100,90',
      'stroke',
      'restore',
    ]);

    const created = createAnnotationMark('diamond', {
      id: 'd2',
      point: { x: 10, y: 20 },
      color: 'green',
      strokeWidth: 2,
    }) as unknown as DiamondMark;
    assert.equal(created.type, 'diamond');
    assert.deepEqual(created.center, { x: 10, y: 20 });
    assert.equal(created.radius, 10);
    const resized = resizeAnnotationMark(created as unknown as AnnotationMark, {
      start: { x: 0, y: 0 },
      point: { x: 3, y: 4 },
      image: { width: 100, height: 100 },
    }) as unknown as DiamondMark;
    assert.equal(resized.radius, 5);

    assert.throws(() => registerAnnotationMarkKind(diamondSpec), /already registered/);
  } finally {
    unregister();
  }

  assert.equal(MARK_KIND_SPECS['diamond'], undefined);
  assert.throws(
    () => normalizeAnnotationMark(diamondMark, { width: 100, height: 100 }),
    /Unknown annotation mark kind: diamond/,
  );
});

test('built-in mark-kind specs drive drag creation and resize geometry', () => {
  const base = {
    id: 'm1',
    point: { x: 10, y: 20 },
    color: 'red' as const,
    strokeWidth: 4,
  };
  const image = { width: 100, height: 100 };

  const arrowStart = createAnnotationMark('arrow', base);
  assert.deepEqual(arrowStart, {
    id: 'm1',
    type: 'arrow',
    from: { x: 10, y: 20 },
    to: { x: 10, y: 20 },
    color: 'red',
    strokeWidth: 4,
  });
  assert.deepEqual(
    normalizeAnnotationMark(
      resizeAnnotationMark(arrowStart, { start: { x: 10, y: 20 }, point: { x: 110, y: -10 }, image }),
      image,
    ),
    {
      id: 'm1',
      type: 'arrow',
      from: { x: 10, y: 20 },
      to: { x: 100, y: 0 },
      color: 'red',
      strokeWidth: 4,
    },
  );

  for (const type of ['rect', 'ellipse'] as const) {
    const start = createAnnotationMark(type, base);
    assert.deepEqual(start, {
      id: 'm1',
      type,
      x: 10,
      y: 20,
      width: 0,
      height: 0,
      color: 'red',
      strokeWidth: 4,
    });
    assert.deepEqual(
      normalizeAnnotationMark(
        resizeAnnotationMark(start, { start: { x: 80, y: 90 }, point: { x: 10, y: 20 }, image }),
        image,
      ),
      {
        id: 'm1',
        type,
        x: 10,
        y: 20,
        width: 70,
        height: 70,
        color: 'red',
        strokeWidth: 4,
      },
    );
  }

  const freehandStart = createAnnotationMark('freehand', base);
  assert.deepEqual(freehandStart, {
    id: 'm1',
    type: 'freehand',
    points: [{ x: 10, y: 20 }],
    color: 'red',
    strokeWidth: 4,
  });
  assert.deepEqual(
    normalizeAnnotationMark(
      resizeAnnotationMark(freehandStart, {
        start: { x: 10, y: 20 },
        point: { x: 120, y: -5 },
        image,
        points: [
          { x: 10, y: 20 },
          { x: 120, y: -5 },
        ],
      }),
      image,
    ),
    {
      id: 'm1',
      type: 'freehand',
      points: [
        { x: 10, y: 20 },
        { x: 100, y: 0 },
      ],
      color: 'red',
      strokeWidth: 4,
    },
  );

  assert.deepEqual(createAnnotationMark('text', base), {
    id: 'm1',
    type: 'text',
    x: 10,
    y: 20,
    text: 'Label',
    color: 'red',
    strokeWidth: 4,
  });
  assert.equal(
    (createAnnotationMark('text', { ...base, text: 'Callout' }) as Extract<AnnotationMark, { type: 'text' }>)
      .text,
    'Callout',
  );
});
