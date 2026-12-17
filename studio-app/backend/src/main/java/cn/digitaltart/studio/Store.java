package cn.digitaltart.studio;

import java.io.*;
import java.nio.file.*;
import java.security.*;
import java.util.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

@Component
public class Store {
  public final Path root;

  public Store(@Value("${studio.data-dir}") String directory) throws IOException {
    root = Path.of(directory).toAbsolutePath().normalize();
    Files.createDirectories(root);
    if (Files.isSymbolicLink(root)) throw new IOException("Data root must not be a symlink");
  }

  public Path resolve(String key) {
    if (key == null
        || key.isBlank()
        || key.chars().anyMatch(c -> c < 32 || "<>\"|?*".indexOf(c) >= 0)
        || key.contains("//")
        || key.contains("\\")
        || key.contains(":")
        || key.startsWith("/")
        || Arrays.asList(key.split("/", -1)).contains("..")
        || Arrays.asList(key.split("/", -1)).contains("."))
      throw ApiException.bad("不安全的storageKey");
    Path target = root.resolve(key).normalize();
    if (!target.startsWith(root) || target.equals(root)) throw ApiException.bad("路径越界");
    Path part = root;
    try {
      for (Path seg : root.relativize(target)) {
        part = part.resolve(seg);
        if (Files.exists(part, LinkOption.NOFOLLOW_LINKS)
            && (Files.isSymbolicLink(part) || !part.toRealPath().startsWith(root.toRealPath())))
          throw ApiException.bad("拒绝符号链接路径");
      }
    } catch (IOException e) {
      throw ApiException.bad("文件路径不可访问");
    }
    return target;
  }

  public void prepare(String key) {
    try {
      Files.createDirectories(resolve(key).getParent());
      resolve(key);
    } catch (IOException e) {
      throw new ApiException(500, "STORAGE_ERROR", "无法创建文件目录");
    }
  }

  public String hash(Path file) {
    try (InputStream in = Files.newInputStream(file)) {
      MessageDigest md = MessageDigest.getInstance("SHA-256");
      byte[] buf = new byte[65536];
      int n;
      while ((n = in.read(buf)) != -1) md.update(buf, 0, n);
      return HexFormat.of().formatHex(md.digest());
    } catch (Exception e) {
      throw new ApiException(500, "STORAGE_ERROR", "无法读取文件");
    }
  }

  public void move(String from, String to) {
    prepare(to);
    try {
      Files.move(resolve(from), resolve(to), StandardCopyOption.ATOMIC_MOVE);
    } catch (IOException e) {
      throw new ApiException(500, "STORAGE_ERROR", "无法登记产物");
    }
  }

  public static String safeName(String raw) {
    String s = raw == null ? "photo" : raw.replace('\\', '/');
    s = s.substring(s.lastIndexOf('/') + 1).replaceAll("[\\p{Cntrl}]", "_");
    if (s.isBlank()) s = "photo";
    return s.substring(0, Math.min(160, s.length()));
  }
}
