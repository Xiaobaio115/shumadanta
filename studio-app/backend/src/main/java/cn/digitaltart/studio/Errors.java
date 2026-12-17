package cn.digitaltart.studio;

import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.*;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.MissingServletRequestParameterException;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MaxUploadSizeExceededException;
import org.springframework.web.servlet.resource.NoResourceFoundException;

@RestControllerAdvice
public class Errors {
  @ExceptionHandler(ApiException.class)
  ResponseEntity<Object> api(ApiException e, HttpServletRequest req) {
    return ResponseEntity.status(e.status)
        .body(LocalSecurity.error(e, req.getAttribute("requestId")));
  }

  @ExceptionHandler({
    HttpMessageNotReadableException.class,
    MissingServletRequestParameterException.class,
    org.springframework.web.multipart.support.MissingServletRequestPartException.class,
    org.springframework.web.method.annotation.MethodArgumentTypeMismatchException.class
  })
  ResponseEntity<Object> bad(Exception e, HttpServletRequest req) {
    return api(ApiException.bad("请求格式不正确"), req);
  }

  @ExceptionHandler(MaxUploadSizeExceededException.class)
  ResponseEntity<Object> size(Exception e, HttpServletRequest req) {
    return api(new ApiException(413, "UPLOAD_TOO_LARGE", "单文件最大100MB，每次最多20张"), req);
  }

  @ExceptionHandler(NoResourceFoundException.class)
  ResponseEntity<Object> missing(Exception e, HttpServletRequest req) {
    return api(ApiException.missing(), req);
  }

  @ExceptionHandler(org.springframework.web.HttpRequestMethodNotSupportedException.class)
  ResponseEntity<Object> method(Exception e, HttpServletRequest req) {
    return api(new ApiException(405, "METHOD_NOT_ALLOWED", "此接口不支持该HTTP方法"), req);
  }

  @ExceptionHandler(org.springframework.web.HttpMediaTypeNotSupportedException.class)
  ResponseEntity<Object> media(Exception e, HttpServletRequest req) {
    return api(new ApiException(415, "UNSUPPORTED_MEDIA_TYPE", "请求内容类型不支持"), req);
  }

  @ExceptionHandler(Exception.class)
  ResponseEntity<Object> other(Exception e, HttpServletRequest req) {
    org.slf4j.LoggerFactory.getLogger(Errors.class)
        .error(
            "requestId={} internal error {}",
            req.getAttribute("requestId"),
            e.getClass().getSimpleName());
    return api(new ApiException(500, "INTERNAL_ERROR", "服务器处理失败，请检查本机服务状态"), req);
  }
}
