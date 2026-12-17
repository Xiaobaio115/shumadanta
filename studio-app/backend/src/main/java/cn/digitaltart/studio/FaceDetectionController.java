package cn.digitaltart.studio;

import com.fasterxml.jackson.databind.JsonNode;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/photos/{photoId}/face-detections")
public class FaceDetectionController {
  final FaceDetection detection;

  public FaceDetectionController(FaceDetection detection) { this.detection = detection; }

  ResponseEntity<Object> response(Object data, HttpServletRequest request, int status) {
    return ResponseEntity.status(status).cacheControl(CacheControl.noStore())
        .body(Catalog.map("data", data, "requestId", request.getAttribute("requestId")));
  }

  @PostMapping
  Object create(@PathVariable String photoId, @RequestBody JsonNode body, HttpServletRequest request) {
    return response(detection.create(photoId, body), request, 202);
  }

  @GetMapping
  Object latest(@PathVariable String photoId, HttpServletRequest request) {
    return response(detection.latest(photoId), request, 200);
  }

  @GetMapping("/{jobId}")
  Object get(@PathVariable String photoId, @PathVariable String jobId, HttpServletRequest request) {
    return response(detection.get(photoId, jobId), request, 200);
  }
}
