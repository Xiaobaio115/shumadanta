package cn.digitaltart.studio;
import static org.junit.jupiter.api.Assertions.*;
import com.fasterxml.jackson.databind.node.*;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
class R31ExpressionValidationTest {
  static ObjectNode expression() {
    ObjectNode value=Json.obj().put("version","mediapipe-expression-v1");
    ObjectNode scores=value.putObject("scores");
    for(String name:new String[]{"eyeBlinkLeft","eyeBlinkRight","eyeWideLeft","eyeWideRight","mouthSmileLeft","mouthSmileRight","jawOpen"}) scores.put(name,.5);
    return value;
  }
  @Test void acceptsOldAndNewResultsWithoutChangingPayload() {
    ObjectNode metrics=R11FaceLandmarksValidationTest.metrics();
    assertDoesNotThrow(()->R11FaceLandmarksValidationTest.validate(metrics));
    ObjectNode face=(ObjectNode)metrics.path("faceDetection").path("faces").get(0);
    face.set("expression",expression()); ObjectNode before=metrics.deepCopy();
    assertDoesNotThrow(()->R11FaceLandmarksValidationTest.validate(metrics));assertEquals(before,metrics);
    face.putNull("expression");assertThrows(ApiException.class,()->R11FaceLandmarksValidationTest.validate(metrics));
  }
  @ParameterizedTest @ValueSource(doubles={-.1,1.1,Double.NaN,Double.POSITIVE_INFINITY})
  void invalidScoreFails(double v){ObjectNode e=expression();((ObjectNode)e.get("scores")).put("jawOpen",v);assertThrows(ApiException.class,()->FaceDetection.validateExpression(e));}
  @ParameterizedTest @ValueSource(strings={"missing","extra","version","null","boolean","text"})
  void malformedFails(String mode){ObjectNode e=expression(),scores=(ObjectNode)e.get("scores");switch(mode){
    case "missing"->scores.remove("eyeBlinkLeft");case "extra"->scores.put("emotion",1);case "version"->e.put("version","v2");
    case "null"->e.putNull("scores");case "boolean"->scores.put("jawOpen",true);case "text"->scores.put("jawOpen","0.5");}
    assertThrows(ApiException.class,()->FaceDetection.validateExpression(e));
  }
}
