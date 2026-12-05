import com.android.apksig.ApkSigner;
import com.android.apksig.ApkVerifier;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.charset.CodingErrorAction;
import java.nio.ByteBuffer;
import java.nio.CharBuffer;
import java.security.*;
import java.security.cert.X509Certificate;
import java.util.*;

class SpaleApkSigner {
  private static String fingerprint(X509Certificate certificate) throws Exception {
    return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(certificate.getEncoded()));
  }
  private static char[] password(InputStream input) throws Exception {
    byte[] bytes = new byte[2048];
    char[] characters = new char[512];
    try {
      int length = 0;
      while (true) {
        int next = input.read();
        if (next == '\n') break;
        if (next < 0 || next == '\r' || next == 0 || length == bytes.length) throw new IOException();
        bytes[length++] = (byte) next;
      }
      if (length == 0) throw new IOException();
      var decoder = StandardCharsets.UTF_8.newDecoder()
          .onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT);
      CharBuffer output = CharBuffer.wrap(characters);
      var status = decoder.decode(ByteBuffer.wrap(bytes, 0, length), output, true);
      if (status.isError()) status.throwException();
      if (status.isOverflow()) throw new IOException();
      status = decoder.flush(output);
      if (status.isError()) status.throwException();
      if (status.isOverflow() || output.position() == 0) throw new IOException();
      return Arrays.copyOf(characters, output.position());
    } finally {
      Arrays.fill(bytes, (byte) 0);
      Arrays.fill(characters, '\0');
    }
  }
  public static void main(String[] args) {
    char[] storePassword = null, keyPassword = null;
    int exitCode = 0;
    try {
      String certificate;
      if (args.length == 6 && args[0].equals("sign") && (args[5].equals("JKS") || args[5].equals("PKCS12"))) {
        storePassword = password(System.in);
        keyPassword = password(System.in);
        KeyStore store = KeyStore.getInstance(args[5], "SUN");
        try (InputStream file = new FileInputStream(args[3])) { store.load(file, storePassword); }
        Key key = store.getKey(args[4], keyPassword);
        if (!(key instanceof PrivateKey)) throw new GeneralSecurityException();
        java.security.cert.Certificate[] original = store.getCertificateChain(args[4]);
        if (original == null || original.length == 0 || original.length > 16) throw new GeneralSecurityException();
        List<X509Certificate> chain = new ArrayList<>();
        for (java.security.cert.Certificate item : original) chain.add((X509Certificate)item);
        certificate = fingerprint(chain.get(0));
        ApkSigner.SignerConfig signer = new ApkSigner.SignerConfig.Builder(args[4], (PrivateKey)key, chain).build();
        new ApkSigner.Builder(Collections.singletonList(signer))
            .setInputApk(new File(args[1])).setOutputApk(new File(args[2]))
            .setV4SigningEnabled(false).setDebuggableApkPermitted(false)
            .setOtherSignersSignaturesPreserved(false).build().sign();
      } else if (args.length == 2 && args[0].equals("verify")) {
        ApkVerifier.Result result = new ApkVerifier.Builder(new File(args[1])).build().verify();
        if (!result.isVerified() || result.getSignerCertificates().size() != 1) throw new GeneralSecurityException();
        certificate = fingerprint(result.getSignerCertificates().get(0));
      } else throw new IllegalArgumentException();
      System.out.println("SPALE_APK_CERT_SHA256:" + certificate);
    } catch (Throwable ignored) {
      exitCode = 2;
    } finally {
      if (storePassword != null) Arrays.fill(storePassword, '\0');
      if (keyPassword != null) Arrays.fill(keyPassword, '\0');
    }
    if (exitCode != 0) System.exit(exitCode);
  }
}
