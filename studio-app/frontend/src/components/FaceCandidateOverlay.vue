<script setup lang="ts">
import { meshContours } from "../domain/face-landmarks";
import type { FaceCandidate } from "../api/types";
defineProps<{ faces: FaceCandidate[]; selectedIds: string[]; panning: boolean }>();
const emit = defineEmits<{ toggle: [id: string] }>();
</script>
<template>
  <div class="face-candidate-overlay" data-testid="face-candidate-overlay" role="group" aria-label="原图人脸候选">
    <svg v-if="faces.some(face => face.mesh)" class="face-contours" data-testid="face-landmark-contours" viewBox="0 0 1 1" preserveAspectRatio="none" aria-label="精细五官参考轮廓">
      <g v-for="face in faces.filter(f => f.mesh)" :key="face.id" :class="{ chosen: selectedIds.includes(face.id) }">
        <polyline v-for="(points, index) in meshContours(face)" :key="index" :points="points" vector-effect="non-scaling-stroke" />
      </g>
    </svg>
    <button v-for="(face, index) in faces" :key="face.id" type="button" class="face-candidate" :class="{ selected: selectedIds.includes(face.id), panning }"
      :aria-label="'画布人脸 ' + (index + 1)" :aria-pressed="selectedIds.includes(face.id)" :data-face-id="face.id"
      :style="{ left: face.x * 100 + '%', top: face.y * 100 + '%', width: face.width * 100 + '%', height: face.height * 100 + '%' }"
      @click.stop="!panning && emit('toggle', face.id)"><span>{{ index + 1 }}</span></button>
  </div>
</template>
<style scoped>
.face-candidate-overlay { position: absolute; inset: 0; pointer-events: none; }
.face-contours { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; overflow: visible; }
.face-contours polyline { fill: none; stroke: #f4f1e9; stroke-width: 1.1px; filter: drop-shadow(0 0 1px #111); }
.face-contours .chosen polyline { stroke: #edb66a; stroke-width: 1.5px; }
.face-candidate { position: absolute; display: block; min-width: 0; min-height: 0; margin: 0; padding: 0; border: 1.5px solid #f4f1e9; border-radius: 2px; background: transparent; box-shadow: 0 0 0 1px #18181880; pointer-events: auto; transition: border-color 120ms ease, background-color 120ms ease; }
.face-candidate.selected { border-color: #edb66a; background: #edb66a12; }
.face-candidate:hover { background: #edb66a20; }
.face-candidate:focus-visible { outline: 2px solid #edb66a; outline-offset: 3px; }
.face-candidate span { position: absolute; left: 0; top: 0; padding: 2px 5px; background: #222b; color: #fff; font-size: 11px; line-height: 1.4; }
.face-candidate.selected span { background: #edb66a; color: #201c16; }
.face-candidate.panning { pointer-events: none; }
@media (prefers-reduced-motion: reduce) { .face-candidate { transition: none; } }
</style>
