export interface BackgroundSource { photoId: string; blobId: string; displayName: string; thumbnailArtifactId: string | null; }
export interface Project {
  id: string;
  name: string;
  createdAt: string;
  updatedAt?: string;
}
export interface ColorParams {
  exposureEv: number;
  temperatureOffset: number;
  tint: number;
  contrast: number;
  highlights: number;
  shadows: number;
  saturation: number;
}
export interface Crop {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface OrdinaryMask {
  kind: "RADIAL" | "LINEAR";
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  feather: number;
  inverted: boolean;
}
export interface ProtectedFeature {
  id: "eye-1" | "eye-2" | "mouth";
  x: number; y: number; rx: number; ry: number; angle: number; enabled: boolean;
}
export interface ProtectedRadialMask extends Omit<OrdinaryMask, "kind"> {
  kind: "PROTECTED_RADIAL";
  version: 1;
  protection: number;
  features: ProtectedFeature[];
}
export type ManualMask = OrdinaryMask | ProtectedRadialMask;
export type DrawableMaskKind = "RADIAL" | "LINEAR" | "BRUSH";
export interface BrushStroke {
  mode: "ADD" | "ERASE";
  radius: number;
  hardness: number;
  opacity: number;
  points: [number, number][];
}
export interface BrushMask {
  kind: "BRUSH";
  version: 1;
  inverted: boolean;
  strokes: BrushStroke[];
}
/** Closed lasso selection. `feather` is a fraction of the shorter image edge. */
export interface PolygonContour {
  kind: "POLYGON";
  inverted: boolean;
  feather: number;
  points: [number, number][];
}
export type PolygonMask = PolygonContour & (
  | { version: 1; holes?: never }
  | { version: 2; holes: [number, number][][] }
);
/** Model-produced subject/hair matte. `classes: []` means the whole subject. */
export type SubjectClass = "HAIR" | "BODY_SKIN" | "FACE_SKIN" | "CLOTHES" | "ACCESSORY";
export interface AlphaMask {
  kind: "ALPHA";
  version: 1 | 2 | 3 | 4;
  /** v3: source-normalized translation; strokes remain in mask-local coordinates. */
  offsetX?: number;
  offsetY?: number;
    /** v4: uniform physical-pixel scale and clockwise degrees about the source centre. */
    scale?: number;
    rotation?: number;
  strokes?: BrushStroke[];
  inverted: boolean;
  feather: number;
  classes: SubjectClass[];
}
export type SelectionMask = ManualMask | BrushMask | PolygonMask | AlphaMask;
interface LocalLayer {
  id: string;
  version: 1;
  enabled: boolean;
  mask: SelectionMask;
}
export interface LocalExposure extends LocalLayer {
  kind: "LOCAL_EXPOSURE";
  exposureEv: number;
}
export interface LocalColor extends LocalLayer {
  kind: "LOCAL_COLOR";
  params: ColorParams;
}
export interface SkinRange {
  version: 1;
  enabled: boolean;
  sampleX: number;
  sampleY: number;
  tolerance: number;
  softness: number;
}
export interface RetouchParams {
  sharedProtection?: { version: 1; enabled: boolean };
  skinRange?: SkinRange;
  amount: number;
  radius: number;
  detailProtection: number;
}
export interface LocalRetouch extends LocalLayer {
  kind: "LOCAL_RETOUCH";
  params: RetouchParams;
}
export interface LocalTint extends LocalLayer { kind: "LOCAL_TINT"; params: { color: string; amount: number; preserveLuminance: boolean } }
export interface LocalBlur extends LocalLayer { kind: "LOCAL_BLUR"; params: { amount: number; radius: number } }
export interface LocalHeal extends LocalLayer { kind: "LOCAL_HEAL"; params: { amount: number; sourceOffsetX: number; sourceOffsetY: number; method?: "TEXTURE_V1" | "BOUNDARY_V1" | "TEXTURE_V2" | "BOUNDARY_V2" } }
export type CreativeLocal = LocalTint | LocalBlur | LocalHeal;
export type LocalAdjustment = LocalExposure | LocalColor | LocalRetouch | CreativeLocal;
interface OverlayBase { id: string; version: 1; enabled: boolean; x: number; y: number; size: number; rotation: number; opacity: number; color: string }
export type StickerShape = "STAR" | "HEART" | "CIRCLE" | "RING";
export type Overlay = (OverlayBase & { kind: "TEXT"; text: string; font: "SYSTEM_SANS" }) | (OverlayBase & { kind: "STICKER"; shape: StickerShape });
export type Background =
  | { mode: "KEEP"; foregroundMaskId: null; backgroundBlobId: null }
  | { mode: "TRANSPARENT"; foregroundMaskId: string; backgroundBlobId: null }
  | { mode: "SOLID"; foregroundMaskId: string; backgroundBlobId: null; color: string }
  | { mode: "IMAGE"; foregroundMaskId: string; backgroundBlobId: string; positionX: number; positionY: number };
export interface ManualControlPoint {
  id: string;
  kind: "TRANSLATE";
  version: 1;
  enabled: boolean;
  x: number;
  y: number;
  dx: number;
  dy: number;
  radius: number;
  strength: number;
}
export type ReshapeFeature = "FACE_WIDTH" | "JAW_WIDTH" | "CHIN_LENGTH" | "EYE_WIDTH" | "EYE_HEIGHT" | "NOSE_WIDTH" | "LIP_WIDTH" | "SHOULDERS" | "WAIST" | "HIPS" | "LIMB";
export interface GeometryTarget {
  id: string; kind: "PAIRED_RESHAPE"; version: 1; enabled: boolean;
  groupId: string; feature: ReshapeFeature; anchors: [number, number][]; amount: number;
}
export type CurveChannel = "master" | "red" | "green" | "blue";
export type HslBand = "red" | "orange" | "yellow" | "green" | "aqua" | "blue" | "purple" | "magenta";
export type GradingZone = "shadows" | "midtones" | "highlights";
export interface CubeLut { size: number; title: string; amount: number; data: [number, number, number][] }
export interface AdvancedColor {
  version: 1; enabled: boolean;
  curves: Record<CurveChannel, number[]>;
  hsl: Record<HslBand, { hue: number; saturation: number; lightness: number }>;
  grading: Record<GradingZone, { hue: number; saturation: number; luminance: number }>;
  lut: CubeLut | null; vignette: number; grain: number; grainSeed: number;
}
export interface Recipe {
  advancedColor?: AdvancedColor;
  schemaVersion: 2;
  pipelineVersion: string;
  source?: { photoId: string; originalSha256: string; orientation: number };
  decode: { profileId: string; decoderVersion: string };
  colorNodes: {
    id: string;
    kind: "BASIC_COLOR";
    version: 1;
    enabled: boolean;
    params: ColorParams;
  }[];
  geometry: { targets: GeometryTarget[]; manualControlPoints: ManualControlPoint[] };
  localAdjustments: LocalAdjustment[];
  background: Background;
  detail: {
    denoise: number;
    clarity: number;
    clarityMethod?: "CLARITY_PROTECTED_V1";
    colorDenoise?: { method: "CHROMA_LOCAL_V1"; amount: number };
    superResolution: { enabled: boolean; scale: 2; modelId: null | "fsrcnn-x2-v1" };
  };
  framing: {
    crop: Crop;
    rotateQuarterTurns: number;
    flipX: boolean;
    flipY: boolean;
  };
  overlays: Overlay[];
  modelManifest: never[];
}
export interface Revision {
  id: string;
  photoId: string;
  parentId: string | null;
  seq: number;
  recipeVersion: number;
  recipe: Recipe;
  recipeHash: string;
  label: string;
  createdAt: string;
}
export type PhotoFlag = "NONE" | "PICK" | "REJECT";
export type ColorLabel = "NONE" | "RED" | "YELLOW" | "GREEN" | "BLUE" | "PURPLE";
export interface Album { id: string; projectId: string; name: string; version: number; photoCount: number; }
export interface OrganizationPatch {
  favorite?: boolean; rating?: number; flag?: PhotoFlag; colorLabel?: ColorLabel;
  addTags?: string[]; removeTags?: string[]; addAlbumIds?: string[]; removeAlbumIds?: string[];
}
export interface Organization {
  flag?: PhotoFlag;
  colorLabel?: ColorLabel;
  tags?: string[];
  albumIds?: string[];
  favorite: boolean;
  rating: number;
  version: number;
}
export type PreviewQuality = "EXACT" | "FAST";
export interface Photo {
  id: string;
  photoId: string;
  projectId: string;
  displayName: string;
  importState: string;
  format: string;
  isRaw: boolean;
  width: number | null;
  height: number | null;
  orientation: number;
  metadata: Record<string, unknown>;
  currentRevisionId: string | null;
  currentRevision?: Revision;
  version: number;
  organization: Organization;
  thumbnailArtifactId: string | null;
  previewArtifactId: string | null;
  previewQuality: PreviewQuality | null;
  processingState: string;
  createdAt: string;
}
export interface Artifact {
  id: string;
  role: string;
  mime: string;
  width: number;
  height: number;
  size: number;
  sha256: string;
  url: string;
}
export type JobState =
  | "QUEUED"
  | "RUNNING"
  | "RETRY_WAIT"
  | "CANCEL_REQUESTED"
  | "SUCCEEDED"
  | "FAILED"
  | "CANCELLED";
export interface FaceExpression {
  version: "mediapipe-expression-v1";
  scores: Record<"eyeBlinkLeft" | "eyeBlinkRight" | "eyeWideLeft" | "eyeWideRight" | "mouthSmileLeft" | "mouthSmileRight" | "jawOpen", number>;
}
export interface FaceCandidate {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  confidence: number;
  landmarks: [number, number][];
  mesh?: [number, number][];
  expression?: FaceExpression;
}
export interface FaceDetection {
  version: "yunet-face-v1" | "mediapipe-landmarks-v1";
  detectorModelSha256?: string;
  skippedFaces?: number;
  sourceSha256: string;
  modelSha256: string;
  width: number;
  height: number;
  detectorWidth: number;
  detectorHeight: number;
  truncated: boolean;
  faces: FaceCandidate[];
}
export interface FaceDetectionJob {
  jobId: string;
  photoId: string;
  state: JobState;
  progress: number;
  errorCode: string | null;
  detection: FaceDetection | null;
}
export interface ObjectSelectionHint {
  kind: "foreground" | "background";
  x: number;
  y: number;
  /** Radius as a fraction of the upright source short edge. */
  radius: number;
}
interface ObjectSelectionContour {
  sourceSha256: string;
  width: number;
  height: number;
  points: [number, number][];
  areaRatio: number;
  iterations: number;
  inputPointCount: number;
}
export type ObjectSelection = ObjectSelectionContour & (
  | { version: "grabcut-object-v1"; holes?: never }
  | { version: "grabcut-object-v2"; holes: [number, number][][] }
  | { version: "grabcut-object-v3" | "grabcut-object-v4"; holes: [number, number][][]; inputHintCount: number }
);
export interface ObjectSelectionJob {
  jobId: string;
  photoId: string;
  state: JobState;
  progress: number;
  errorCode: string | null;
  selection: ObjectSelection | null;
}

export interface Job {
  metrics?: { detailRegion?: { left: number; top: number; width: number; height: number; fullWidth: number; fullHeight: number } };
  id: string;
  type: "INGEST" | "PREVIEW" | "EXPORT" | "ANALYZE";
  state: JobState;
  photoId: string;
  revisionId: string | null;
  progress: number;
  stage: string;
  errorCode?: string;
  errorDetails?: unknown;
  request: Record<string, unknown>;
  artifacts: Artifact[];
  createdAt: string;
  updatedAt: string;
}
export interface PreviewTicket {
  previewQuality: PreviewQuality;
  jobId: string;
  draftHash?: string;
  renderKey: string;
  revisionId: string;
}
export interface ExportBatch {
  id: string;
  projectId: string;
  options: { format: "JPEG" | "PNG"; quality?: number };
  createdAt: string;
  items: {
    id: string;
    photoId: string;
    revisionId: string;
    jobId: string;
    outputName: string;
    state: JobState;
    artifacts: Artifact[];
  }[];
}
export interface ImportResult {
  importGroupId: string;
  photoIds: string[];
  ingestJobIds: string[];
  rejected: {
    name?: string;
    filename?: string;
    code?: string;
    message?: string;
    reason?: string;
  }[];
}
export interface Health {
  status: string;
  workerConfigured: boolean;
  workerOnline: boolean;
  databaseVersion: number;
}
export interface Capabilities {
  tools: {
    toolId: string;
    implementationState: string;
    availability: string;
    reason: string;
  }[];
  worker: unknown;
}
