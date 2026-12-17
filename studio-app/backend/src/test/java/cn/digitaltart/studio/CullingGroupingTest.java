package cn.digitaltart.studio;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.node.*;
import java.util.*;
import org.junit.jupiter.api.Test;

class CullingGroupingTest {
  CullingAnalysis.Member member(String id, int ordinal, String hash, String dhash, double score) {
    ObjectNode a = Json.obj().put("sourcePixelHash", hash.repeat(64)).put("width", 1200).put("height", 800)
        .put("dHash", dhash).put("lumaStd", .2).put("score", score);
    ArrayNode histogram = a.putArray("histogram");
    for (int i = 0; i < 48; i++) histogram.add(1.0/48);
    return new CullingAnalysis.Member(id, ordinal, a);
  }
  ObjectNode a(CullingAnalysis.Member m) { return (ObjectNode) m.analysis(); }

  @Test void completeLinkNeverMergesDissimilarChainEndpoints() {
    var a = member("a", 0, "a", "0000000000000000", 90);
    var b = member("b", 1, "b", "00000000000000ff", 95);
    var c = member("c", 2, "c", "000000000000ffff", 80);
    assertTrue(CullingAnalysis.matches(a, b)); assertTrue(CullingAnalysis.matches(b, c));
    assertFalse(CullingAnalysis.matches(a, c));
    var groups = CullingAnalysis.groups(List.of(a,b,c));
    assertEquals(2, groups.size()); assertEquals(List.of("a","b"), groups.get(0).get("photoIds"));
    assertEquals("SIMILAR", groups.get(0).get("kind")); assertEquals("b", groups.get(0).get("recommendedPhotoId"));
    assertEquals("SINGLE", groups.get(1).get("kind"));
    assertEquals(groups, CullingAnalysis.groups(List.of(c,a,b)));
  }

  @Test void exactAtomsAreNeverSplitByEarlierSimilarMember() {
    var a = member("a", 0, "a", "0000000000000000", 50);
    var b = member("b", 1, "b", "00000000000000ff", 60);
    var c = member("c", 2, "b", "000000000000ffff", 70);
    // Deliberately inconsistent descriptors stress exact priority and all-member matching.
    var groups = CullingAnalysis.groups(List.of(a,b,c));
    assertEquals(2, groups.size()); assertEquals(List.of("a"), groups.get(0).get("photoIds"));
    assertEquals(List.of("b","c"), groups.get(1).get("photoIds"));
    assertEquals("EXACT", groups.get(1).get("kind")); assertEquals("c", groups.get(1).get("recommendedPhotoId"));
  }

  @Test void lowTextureBlocksSimilarityButExactDimensionsAndPixelsStillMatch() {
    var a = member("a", 0, "a", "0000000000000000", 50);
    var b = member("b", 1, "b", "0000000000000000", 90);
    var copy = member("copy", 2, "a", "0000000000000000", 50);
    a(a).put("lumaStd", .019999); a(copy).put("lumaStd", 0);
    var groups = CullingAnalysis.groups(List.of(a,b,copy));
    assertEquals(2, groups.size()); assertEquals("EXACT", groups.get(0).get("kind"));
    assertEquals(List.of("a","copy"), groups.get(0).get("photoIds"));
    assertEquals("a", groups.get(0).get("recommendedPhotoId"));
    a(copy).put("width", 800).put("height", 1200);
    assertEquals(3, CullingAnalysis.groups(List.of(a,b,copy)).size());
  }

  @Test void similarityThresholdsAndStableIds() {
    var a = member("a", 0, "a", "0000000000000000", 50);
    var b = member("b", 1, "b", "00000000000000ff", 50);
    a(a).put("lumaStd", .02); a(b).put("lumaStd", .02);
    a(a).put("width", 1140); // relative ratio difference exactly .05 against width 1200.
    assertTrue(CullingAnalysis.matches(a,b));
    a(a).put("width", 1139); assertFalse(CullingAnalysis.matches(a,b));
    a(a).put("width", 1200); a(b).put("dHash", "00000000000001ff");
    assertFalse(CullingAnalysis.matches(a,b)); a(b).put("dHash", "00000000000000ff");
    ArrayNode ah = (ArrayNode) a(a).path("histogram"), bh = (ArrayNode) a(b).path("histogram");
    for (int i=0;i<48;i++) { ah.set(i, DoubleNode.valueOf(0)); bh.set(i, DoubleNode.valueOf(0)); }
    for (int i=0;i<3;i++) { ah.set(i*16, DoubleNode.valueOf(1.0/3)); bh.set(i*16, DoubleNode.valueOf(1.0/3)); }
    bh.set(0, DoubleNode.valueOf(1.0/3-.125)); bh.set(1, DoubleNode.valueOf(.125));
    assertTrue(CullingAnalysis.matches(a,b));
    bh.set(0, DoubleNode.valueOf(1.0/3-.126)); bh.set(1, DoubleNode.valueOf(.126));
    assertFalse(CullingAnalysis.matches(a,b));
    bh.set(0, DoubleNode.valueOf(1.0/3-.125)); bh.set(1, DoubleNode.valueOf(.125));
    var before = CullingAnalysis.groups(List.of(a,b));
    a(b).put("score", 99);
    var after = CullingAnalysis.groups(List.of(b,a));
    assertEquals(before.get(0).get("id"), after.get(0).get("id"));
    assertEquals("a", before.get(0).get("recommendedPhotoId"));
    assertEquals("b", after.get(0).get("recommendedPhotoId"));
  }

  @Test void everyMemberAppearsExactlyOnceAndEverySimilarPairMatches() {
    List<CullingAnalysis.Member> members = new ArrayList<>();
    for (int i=0;i<20;i++) members.add(member("p"+i,i,Integer.toHexString(i%16),String.format("%016x", (1L << (i+1))-1),i));
    var groups = CullingAnalysis.groups(members);
    List<String> ids = new ArrayList<>();
    for (var group : groups) {
      @SuppressWarnings("unchecked") List<String> groupIds = (List<String>) group.get("photoIds");
      ids.addAll(groupIds);
      if ("SIMILAR".equals(group.get("kind")))
        for (String left : groupIds) for (String right : groupIds)
          assertTrue(CullingAnalysis.matches(members.stream().filter(m -> m.photoId().equals(left)).findFirst().orElseThrow(),
              members.stream().filter(m -> m.photoId().equals(right)).findFirst().orElseThrow()));
    }
    assertEquals(20, ids.size()); assertEquals(20, new HashSet<>(ids).size());
  }
}
