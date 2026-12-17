package cn.digitaltart.studio;

import com.fasterxml.jackson.databind.JsonNode;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.stream.StreamSupport;

/** Shared by catalog enqueue and job claim so every entry path uses the same live workers. */
final class WorkerRegistry {
  record Worker(Set<String> capabilities, JsonNode runtime, JsonNode decoders, Instant seen) {}

  final Map<String, Worker> workers = new ConcurrentHashMap<>();

  boolean online(Worker worker) {
    return worker.seen().isAfter(Instant.now().minusSeconds(35));
  }

  boolean decodes(Worker worker, String decoder) {
    return decoder == null || StreamSupport.stream(worker.decoders().spliterator(), false)
        .anyMatch(d -> decoder.equals(d.asText()));
  }

  boolean supports(String capability, String decoder) {
    return workers.values().stream().anyMatch(w -> online(w)
        && w.capabilities().contains(capability)
        && (!"FACE_DETECT".equals(capability) || acceptsFace(w, FaceDetection.VERSION, decoder))
        && (!"FACE_LANDMARKS".equals(capability) || acceptsFace(w, FaceDetection.LANDMARKS_VERSION, decoder))
        && (!"FACE_PROTECTION".equals(capability)
            || w.capabilities().containsAll(Set.of("PREVIEW", "EXPORT")))
        && (!"IMAGE_BACKGROUND".equals(capability)
             || (w.capabilities().containsAll(Set.of("PREVIEW", "EXPORT")) && (decodes(w, "PNG") || decodes(w, "JPEG"))))
         && (!"ADVANCED_COLOR".equals(capability)
            || (w.capabilities().containsAll(Set.of("PREVIEW", "EXPORT")) && !w.decoders().isEmpty()))
        && (!"PARAMETRIC_RESHAPE".equals(capability)
            || (w.capabilities().containsAll(Set.of("PREVIEW", "EXPORT")) && !w.decoders().isEmpty()))
        && (!"CLARITY_PROTECTED_V1".equals(capability)
            || (w.capabilities().containsAll(Set.of("PREVIEW", "EXPORT")) && !w.decoders().isEmpty()))
        && (!"COLOR_DENOISE_V1".equals(capability)
            || (w.capabilities().containsAll(Set.of("PREVIEW", "EXPORT")) && !w.decoders().isEmpty()))
        && (!"SUPER_RESOLUTION".equals(capability)
            || (w.capabilities().containsAll(Set.of("PREVIEW", "EXPORT")) && !w.decoders().isEmpty()))
        && (!"SHARED_FACE_PROTECTION".equals(capability)
            || (w.capabilities().containsAll(Set.of("PREVIEW", "EXPORT", "FACE_PROTECTION")) && !w.decoders().isEmpty()))
        && (!"SKIN_RANGE".equals(capability)
            || (w.capabilities().containsAll(Set.of("PREVIEW", "EXPORT")) && !w.decoders().isEmpty()))
        && (!"MASK_REFINE".equals(capability)
            || w.capabilities().containsAll(Set.of("SUBJECT_SEGMENT", "PREVIEW", "EXPORT")))
        && (!"MASK_FINE_REFINE".equals(capability)
            || w.capabilities().containsAll(Set.of("MASK_REFINE", "SUBJECT_SEGMENT", "PREVIEW", "EXPORT")))
        && (!"MASK_TRANSFORM".equals(capability)
            || w.capabilities().containsAll(Set.of("MASK_REFINE", "SUBJECT_SEGMENT", "PREVIEW", "EXPORT")))
        && (!"MASK_AFFINE".equals(capability)
            || w.capabilities().containsAll(Set.of("MASK_TRANSFORM", "MASK_REFINE", "SUBJECT_SEGMENT", "PREVIEW", "EXPORT")))
        && (!"OBJECT_REFINE".equals(capability) || w.capabilities().contains("ANALYZE"))
        && (!"OBJECT_REFINE_HINTS".equals(capability) || acceptsObject(w, ObjectSelection.VERSION_V3, decoder))
        && (!"OBJECT_REFINE_FINE_HINTS".equals(capability) || acceptsObject(w, ObjectSelection.VERSION_V4, decoder))
        && decodes(w, decoder));
  }

  boolean acceptsFace(Worker worker, String version, String decoder) {
    return FaceDetection.isVersion(version)
        && worker.capabilities().containsAll(Set.of("ANALYZE", "FACE_DETECT"))
        && (!FaceDetection.LANDMARKS_VERSION.equals(version) || worker.capabilities().contains("FACE_LANDMARKS"))
        && !worker.decoders().isEmpty() && decodes(worker, decoder);
  }

  boolean acceptsObject(Worker worker, String version, String decoder) {
    return ObjectSelection.isVersion(version)
        && worker.capabilities().containsAll(Set.of("ANALYZE", "OBJECT_REFINE"))
        && (!ObjectSelection.usesHints(version) || worker.capabilities().contains("OBJECT_REFINE_HINTS"))
        && (!ObjectSelection.VERSION_V4.equals(version) || worker.capabilities().contains("OBJECT_REFINE_FINE_HINTS"))
        && !worker.decoders().isEmpty() && decodes(worker, decoder);
  }

  boolean acceptsRender(Worker worker, String type, String decoder, JsonNode recipe) {
    return acceptsRender(worker, type, decoder, recipe, null);
  }

  boolean acceptsRender(Worker worker, String type, String decoder, JsonNode recipe, String backgroundDecoder) {
    return worker.capabilities().contains(type) && decodes(worker, decoder)
        && (!ImageBackground.required(recipe) || (worker.capabilities().contains("IMAGE_BACKGROUND") && backgroundDecoder != null && decodes(worker, backgroundDecoder)))
        && (!recipe.has("advancedColor") || worker.capabilities().contains("ADVANCED_COLOR"))
        && (!Recipe.requiresParametricReshape(recipe) || worker.capabilities().contains("PARAMETRIC_RESHAPE"))
        && (!Recipe.requiresFaceProtection(recipe) || worker.capabilities().contains("FACE_PROTECTION"))
        && (!Recipe.requiresProtectedClarity(recipe) || worker.capabilities().contains("CLARITY_PROTECTED_V1"))
        && (!Recipe.requiresColorDenoise(recipe) || worker.capabilities().contains("COLOR_DENOISE_V1"))
        && (!Recipe.requiresSuperResolution(recipe) || worker.capabilities().contains("SUPER_RESOLUTION"))
        && (!Recipe.requiresSharedFaceProtection(recipe) || worker.capabilities().contains("SHARED_FACE_PROTECTION"))
        && (!Recipe.requiresSkinRange(recipe) || worker.capabilities().contains("SKIN_RANGE"))
        && (!Recipe.requiresSubjectSegment(recipe) || worker.capabilities().contains("SUBJECT_SEGMENT"))
        && (!Recipe.requiresMaskRefine(recipe) || worker.capabilities().contains("MASK_REFINE"))
        && (!Recipe.requiresFineMaskRefine(recipe) || worker.capabilities().contains("MASK_FINE_REFINE"))
        && (!Recipe.requiresMaskTransform(recipe) || worker.capabilities().contains("MASK_TRANSFORM"))
        && (!Recipe.requiresMaskAffine(recipe) || worker.capabilities().contains("MASK_AFFINE"));
  }

  void requireRender(String type, String decoder, JsonNode recipe) {
    requireRender(type, decoder, recipe, null);
  }

  void requireRender(String type, String decoder, JsonNode recipe, String backgroundDecoder) {
    if (workers.values().stream().anyMatch(w -> online(w) && acceptsRender(w, type, decoder, recipe, backgroundDecoder))) return;
    boolean subject = Recipe.requiresSubjectSegment(recipe);
    boolean skinRange = Recipe.requiresSkinRange(recipe);
    List<String> features = new ArrayList<>();
    if (ImageBackground.required(recipe)) features.add("IMAGE_BACKGROUND/" + backgroundDecoder);
    if (recipe.has("advancedColor")) features.add("ADVANCED_COLOR");
    if (Recipe.requiresParametricReshape(recipe)) features.add("PARAMETRIC_RESHAPE");
    if (Recipe.requiresFineMaskRefine(recipe)) features.add("MASK_FINE_REFINE");
    if (Recipe.requiresMaskAffine(recipe)) features.add("MASK_AFFINE");
    if (Recipe.requiresMaskTransform(recipe)) features.add("MASK_TRANSFORM");
    if (subject) features.add("SUBJECT_SEGMENT");
    if (Recipe.requiresMaskRefine(recipe)) features.add("MASK_REFINE");
    if (Recipe.requiresFaceProtection(recipe)) features.add("FACE_PROTECTION");
    if (skinRange) features.add("SKIN_RANGE");
    if (Recipe.requiresSharedFaceProtection(recipe)) features.add("SHARED_FACE_PROTECTION");
    if (Recipe.requiresProtectedClarity(recipe)) features.add("CLARITY_PROTECTED_V1");
    if (Recipe.requiresColorDenoise(recipe)) features.add("COLOR_DENOISE_V1");
    if (Recipe.requiresSuperResolution(recipe)) features.add("SUPER_RESOLUTION");
    String code = Recipe.requiresProtectedClarity(recipe) ? "CLARITY_PROTECTED_UNAVAILABLE" : Recipe.requiresFineMaskRefine(recipe) ? "MASK_FINE_REFINE_UNAVAILABLE" : Recipe.requiresColorDenoise(recipe) ? "COLOR_DENOISE_UNAVAILABLE" : ImageBackground.required(recipe) ? "IMAGE_BACKGROUND_UNAVAILABLE" : recipe.has("advancedColor") ? "ADVANCED_COLOR_UNAVAILABLE" : Recipe.requiresParametricReshape(recipe) ? "PARAMETRIC_RESHAPE_UNAVAILABLE" : Recipe.requiresMaskAffine(recipe) ? "MASK_AFFINE_UNAVAILABLE" : Recipe.requiresSuperResolution(recipe) ? "SUPER_RESOLUTION_UNAVAILABLE" : Recipe.requiresSharedFaceProtection(recipe) ? "SHARED_FACE_PROTECTION_UNAVAILABLE" : Recipe.requiresMaskTransform(recipe) ? "MASK_TRANSFORM_UNAVAILABLE" : Recipe.requiresMaskRefine(recipe) ? "MASK_REFINE_UNAVAILABLE" : subject ? "SUBJECT_SEGMENT_UNAVAILABLE"
        : skinRange ? "SKIN_RANGE_UNAVAILABLE" : "FACE_PROTECTION_UNAVAILABLE";
    throw new ApiException(503, code,
        "需要同一在线worker同时支持" + type + "、" + String.join("、", features) + "及原图格式" + decoder + "；不会降级丢弃配方参数", true);
  }
}
