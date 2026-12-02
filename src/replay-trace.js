import * as THREE from 'three';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';

export function replayTrace(parent, segments, color, priority) {
  if (!segments.length) return null;
  const geometry = new LineSegmentsGeometry().setPositions(segments.flatMap(({ a, b }) => [...a, ...b]));
  const end = geometry.attributes.instanceEnd;
  end.data.setUsage(THREE.DynamicDrawUsage);
  const group = new THREE.Group();
  for (const [index, [lineColor, linewidth]] of [[0x172129, 9], [color, 5]].entries()) {
    const material = new LineMaterial({ color: lineColor, linewidth, depthTest: false, depthWrite: false, transparent: true });
    const line = new LineSegments2(geometry, material);
    line.renderOrder = priority + index;
    group.add(line);
  }
  group.visible = false;
  parent.add(group);
  let previous = -1;
  return {
    show(seconds) {
      group.visible = seconds > 0;
      if (!group.visible) return;
      const next = segments.findIndex(({ finish }) => finish >= seconds);
      const index = next < 0 ? segments.length - 1 : next;
      if (previous >= 0 && previous !== index) {
        const { b } = segments[previous];
        end.setXYZ(previous, b.x, b.y, b.z);
      }
      const { a, b, start, finish } = segments[index];
      const t = finish === start ? 1 : THREE.MathUtils.clamp((seconds - start) / (finish - start), 0, 1);
      end.setXYZ(index, THREE.MathUtils.lerp(a.x, b.x, t), THREE.MathUtils.lerp(a.y, b.y, t), THREE.MathUtils.lerp(a.z, b.z, t));
      geometry.instanceCount = index + 1;
      end.data.needsUpdate = true;
      previous = index;
    }
  };
}
