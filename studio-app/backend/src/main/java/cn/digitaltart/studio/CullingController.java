package cn.digitaltart.studio;

import com.fasterxml.jackson.databind.JsonNode;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1")
public class CullingController {
  final Culling culling;

  public CullingController(Culling culling) { this.culling = culling; }

  ResponseEntity<Object> response(Object data, HttpServletRequest request, int status) {
    return ResponseEntity.status(status).cacheControl(CacheControl.noStore())
        .body(Catalog.map("data", data, "requestId", request.getAttribute("requestId")));
  }

  @PostMapping("/projects/{projectId}/culling-runs")
  Object create(@PathVariable String projectId, @RequestBody JsonNode body,
      @RequestHeader(value = "Idempotency-Key", required = false) String key, HttpServletRequest request) {
    return response(culling.create(projectId, body, key), request, 201);
  }

  @GetMapping("/projects/{projectId}/culling-runs")
  Object list(@PathVariable String projectId, HttpServletRequest request) {
    return response(culling.list(projectId), request, 200);
  }

  @GetMapping("/culling-runs/{id}")
  Object get(@PathVariable String id, HttpServletRequest request) {
    return response(culling.get(id), request, 200);
  }

  @PatchMapping("/culling-runs/{id}/decisions")
  Object decisions(@PathVariable String id, @RequestBody JsonNode body, HttpServletRequest request) {
    return response(culling.decisions(id, body), request, 200);
  }
}
