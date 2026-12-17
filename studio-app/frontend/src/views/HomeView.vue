<script setup lang="ts">
import { computed, ref } from "vue";
import { useRouter } from "vue-router";
import { useWorkspace } from "../stores/workspace";
import { artifactUrl } from "../api/client";
import AppHeader from "../components/AppHeader.vue";
import ImportDialog from "../components/ImportDialog.vue";
import TaskCenter from "../components/TaskCenter.vue";
import AssistantPanel from "../components/AssistantPanel.vue";
import Modal from "../components/Modal.vue";
import Icon from "../components/Icon.vue";
const ws = useWorkspace(),
  router = useRouter();
const importing = ref(false),
  sample = ref(""),
  assistant = ref(false),
  tasks = ref(false);
const recentPhotos = computed(() =>
  ws.recent
    .filter(
      (r) =>
        r.photoId &&
        ws.photoCache[r.photoId] &&
        ws.projects.some((p) => p.id === r.projectId),
    )
    .slice(0, 8),
);
const orderedProjects = computed(() =>
  [...ws.projects].sort((a, b) =>
    (
      ws.recent.find((r) => r.projectId === b.id)?.at ?? b.createdAt
    ).localeCompare(
      ws.recent.find((r) => r.projectId === a.id)?.at ?? a.createdAt,
    ),
  ),
);
const samples = [
  { file: "coffee.png", name: "午后咖啡", author: "Rachel Michetti · CC0" },
  { file: "astronaut.png", name: "人像与光线", author: "NASA · 公有领域" },
  {
    file: "chelsea.png",
    name: "细节与色彩",
    author: "Stefan van der Walt · CC0",
  },
];
const base = import.meta.env.BASE_URL;
function enter(mode: "creative" | "studio") {
  ws.setMode(mode);
  void router.push({
    name: mode,
    params: ws.projectId ? { projectId: ws.projectId } : {},
    query: ws.photoId ? { photoId: ws.photoId } : {},
  });
}
function openProject(id: string, photoId?: string) {
  const last = ws.recent.find((r) => r.projectId === id);
  void router.push({
    name: last?.mode ?? ws.mode,
    params: { projectId: id },
    query:
      photoId || last?.photoId ? { photoId: photoId ?? last?.photoId } : {},
  });
}
function cover(id: string) {
  const r = ws.recent.find(
    (r) =>
      r.projectId === id &&
      r.photoId &&
      ws.photoCache[r.photoId]?.thumbnailArtifactId,
  );
  return r?.photoId
    ? artifactUrl(ws.photoCache[r.photoId]?.thumbnailArtifactId)
    : "";
}
</script>
<template>
  <div class="home-page">
    <AppHeader home @assistant="assistant = true" @tasks="tasks = true" />
    <main class="home-content">
      <div class="home-title">
        <div>
          <p class="eyebrow">YOUR LOCAL PHOTO STUDIO</p>
          <h1>开始一段新的创作</h1>
          <p class="muted">从选片到成片，在同一个工作室里完成。</p>
        </div>
        <button
          class="primary"
          @click="
            sample = '';
            importing = true;
          "
        >
          <Icon name="Plus" />新建项目并导入
        </button>
      </div>
      <div v-if="!ws.connected" class="connection-banner">
        <Icon name="CircleAlert" /><span
          >本机服务未连接。启动服务后即可读取项目与编辑照片。</span
        ><button @click="ws.connect">重新连接</button>
      </div>
      <section class="mode-entries" aria-label="选择工作模式">
        <button class="mode-entry creative-entry" @click="enter('creative')">
          <span class="entry-copy"
            ><span class="eyebrow">CREATE WITH EASE</span
            ><strong>轻松创作</strong><span>大画布，轻操作，让调整更直观。</span
            ><span class="entry-tags">调色 · 裁剪 · 快速导出</span
            ><span class="entry-link"
              >进入创作<Icon name="ArrowUpRight" /></span></span
          ><img
            :src="`${base}samples/coffee.png`"
            alt="公开样片：一杯拉花咖啡"
          /></button
        ><button class="mode-entry studio-entry" @click="enter('studio')">
          <span class="entry-copy"
            ><span class="eyebrow">CRAFT EVERY DETAIL</span
            ><strong>专业工作室</strong
            ><span>整理照片，精细调整，保留每次创作。</span
            ><span class="entry-tags">RAW · 版本历史 · 批量导出</span
            ><span class="entry-link"
              >进入工作室<Icon name="ArrowUpRight" /></span></span
          ><span class="studio-art"
            ><img
              :src="`${base}samples/astronaut.png`"
              alt="公开样片：NASA 宇航员肖像" /><span
              class="frame-corner top"
            ></span
            ><span class="frame-corner bottom"></span
          ></span>
        </button>
      </section>
      <section class="recent-section">
        <div class="section-title">
          <h2>
            最近项目<span>{{ ws.projects.length }}</span>
          </h2>
          <button class="quiet" @click="ws.connect">
            <Icon name="RefreshCw" />刷新
          </button>
        </div>
        <div v-if="!orderedProjects.length" class="recent-empty">
          <Icon name="FolderOpen" :size="26" />
          <div>
            <strong>你的第一组照片，从这里开始</strong>
            <p>导入后，项目与最近编辑记录会保存在这里。</p>
          </div>
          <button
            @click="
              sample = '';
              importing = true;
            "
          >
            导入照片
          </button>
        </div>
        <div v-else class="project-list">
          <button
            v-for="project in orderedProjects"
            :key="project.id"
            class="project-row"
            @click="openProject(project.id)"
          >
            <img
              v-if="cover(project.id)"
              :src="cover(project.id)"
              :alt="project.name + '项目封面'"
            /><span v-else class="project-placeholder"
              ><Icon name="FolderOpen" :size="25" /></span
            ><span
              ><strong>{{ project.name }}</strong
              ><small>{{
                new Date(
                  ws.recent.find((r) => r.projectId === project.id)?.at ??
                    project.createdAt,
                ).toLocaleDateString("zh-CN")
              }}</small></span
            ><Icon name="ArrowUpRight" />
          </button>
        </div>
      </section>
      <section v-if="recentPhotos.length" class="recent-section">
        <div class="section-title"><h2>最近编辑照片</h2></div>
        <div class="recent-photo-list">
          <button
            v-for="item in recentPhotos"
            :key="item.photoId"
            @click="openProject(item.projectId, item.photoId)"
          >
            <img
              v-if="ws.photoCache[item.photoId!]?.thumbnailArtifactId"
              :src="
                artifactUrl(ws.photoCache[item.photoId!]?.thumbnailArtifactId)
              "
              :alt="ws.photoCache[item.photoId!]?.displayName"
            /><span>{{ ws.photoCache[item.photoId!]?.displayName }}</span>
          </button>
        </div>
      </section>
      <section class="sample-section">
        <div class="section-title">
          <h2>试试公开样片</h2>
          <p>主动导入后才会出现在你的项目中</p>
        </div>
        <div class="sample-list">
          <button
            v-for="item in samples"
            :key="item.file"
            @click="
              sample = item.file;
              importing = true;
            "
          >
            <img
              :src="`${base}samples/${item.file}`"
              :alt="item.name + '公开样片'"
            /><span
              ><strong>{{ item.name }}</strong
              ><small>{{ item.author }}</small></span
            ><Icon name="Plus" />
          </button>
        </div>
      </section>
      <footer class="home-footer">
        <span>数码蛋挞 · 本机摄影工作室</span
        ><span
          ><i :class="{ online: ws.engineState === 'online' }"></i
          >{{
            ws.engineLabel
          }}</span
        >
      </footer>
    </main>
    <ImportDialog
      v-if="importing"
      new-project
      :sample="sample"
      @close="importing = false"
    /><TaskCenter v-if="tasks" @close="tasks = false" /><Modal
      v-if="assistant"
      title="AI 助手"
      @close="assistant = false"
      ><AssistantPanel
        @tasks="
          assistant = false;
          tasks = true;
        "
    /></Modal>
  </div>
</template>
