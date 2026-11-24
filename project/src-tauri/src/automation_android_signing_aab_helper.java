import jdk.security.jarsigner.JarSigner;
import com.sun.nio.file.ExtendedOpenOption;
import java.io.*;
import java.nio.*;
import java.nio.charset.*;
import java.nio.channels.*;
import java.nio.file.*;
import java.security.*;
import java.security.cert.X509Certificate;
import java.util.*;
import java.util.jar.*;
import java.util.zip.*;

class SpaleAabSigner {
  private static final long MAX_FILE = 512L * 1024 * 1024;
  private static final long MAX_EXPANDED = 1024L * 1024 * 1024;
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
  private static boolean signature(String name) throws IOException {
    String upper = name.toUpperCase(Locale.ROOT);
    if (!upper.startsWith("META-INF/")) return false;
    if (!name.startsWith("META-INF/")) throw new IOException();
    String leaf = upper.substring(9);
    if (leaf.contains("/")) return false;
    if (leaf.startsWith("SIG-")) throw new IOException();
    boolean match = leaf.equals("MANIFEST.MF") || leaf.endsWith(".SF") || leaf.endsWith(".RSA") || leaf.endsWith(".DSA") || leaf.endsWith(".EC");
    if (!match) return false;
    if (!name.equals(upper)) throw new IOException();
    if (!leaf.equals("MANIFEST.MF") && !leaf.substring(0, leaf.lastIndexOf('.')).matches("[A-Z0-9_-]{1,8}")) throw new IOException();
    return true;
  }
  private static void name(String name, Set<String> seen) throws IOException {
    if (name.isEmpty() || name.length() > 2048 || name.startsWith("/") || name.contains("\\") || name.contains(":")) throw new IOException();
    String normalized = name.endsWith("/") ? name.substring(0, name.length() - 1) : name;
    if (!seen.add(normalized.toLowerCase(Locale.ROOT))) throw new IOException();
    for (int i = 0; i < name.length(); i++) if (Character.isISOControl(name.charAt(i))) throw new IOException();
    for (String part : normalized.split("/", -1)) if (part.isEmpty() || part.equals(".") || part.equals("..") || part.endsWith(".") || part.endsWith(" ")) throw new IOException();
  }
  private static long consume(InputStream input, OutputStream output, long expected, long started) throws IOException {
    if (expected < 0 || expected > MAX_FILE) throw new IOException();
    byte[] buffer = new byte[65536];
    long total = 0;
    for (int n; (n = input.read(buffer)) != -1;) {
      if (System.nanoTime() - started > 180_000_000_000L || (total += n) > expected) throw new IOException();
      if (output != null) output.write(buffer, 0, n);
    }
    if (total != expected) throw new IOException();
    return total;
  }
  private static OutputStream keepOpen(FileChannel channel) {
    return new FilterOutputStream(Channels.newOutputStream(channel)) {
      @Override public void write(byte[] bytes, int offset, int length) throws IOException { out.write(bytes, offset, length); }
      @Override public void close() throws IOException { flush(); }
    };
  }
  private static FileChannel unsignedCopy(Path source, Path target) throws Exception {
    if (Files.size(source) > MAX_FILE) throw new IOException();
    FileChannel channel = FileChannel.open(target, StandardOpenOption.CREATE_NEW, StandardOpenOption.READ, StandardOpenOption.WRITE,
        ExtendedOpenOption.NOSHARE_WRITE, ExtendedOpenOption.NOSHARE_DELETE);
    try {
      try (ZipFile zip = new ZipFile(source.toFile()); ZipOutputStream output = new ZipOutputStream(keepOpen(channel))) {
      if (zip.size() == 0 || zip.size() > 20000) throw new IOException();
      Set<String> seen = new HashSet<>();
      long total = 0, started = System.nanoTime();
      for (Enumeration<? extends ZipEntry> entries = zip.entries(); entries.hasMoreElements();) {
        ZipEntry entry = entries.nextElement();
        name(entry.getName(), seen);
        boolean excluded = signature(entry.getName());
        if (entry.isDirectory() && (entry.getSize() != 0 || excluded)) throw new IOException();
        if (entry.getSize() < 0 || entry.getSize() > MAX_FILE || (total += entry.getSize()) > MAX_EXPANDED) throw new IOException();
        if (!excluded) output.putNextEntry(new ZipEntry(entry.getName()));
        try (InputStream input = zip.getInputStream(entry)) { consume(input, excluded ? null : output, entry.getSize(), started); }
        if (!excluded) output.closeEntry();
      }
      }
      channel.force(true);
      if (channel.size() > MAX_FILE) throw new IOException();
      return channel;
    } catch (Throwable failure) { channel.close(); throw failure; }
  }
  private static String verify(Path path) throws Exception {
    if (Files.size(path) > MAX_FILE) throw new IOException();
    try (JarFile jar = new JarFile(path.toFile(), true, ZipFile.OPEN_READ, JarFile.baseVersion())) {
      if (jar.size() == 0 || jar.size() > 20000) throw new IOException();
      Set<String> seen = new HashSet<>();
      String fingerprint = null;
      long total = 0, started = System.nanoTime();
      int payloads = 0;
      boolean config = false, manifest = false;
      for (Enumeration<JarEntry> entries = jar.entries(); entries.hasMoreElements();) {
        JarEntry entry = entries.nextElement();
        name(entry.getName(), seen);
        boolean excluded = signature(entry.getName());
        if (entry.isDirectory() && (entry.getSize() != 0 || excluded)) throw new IOException();
        if (entry.getSize() < 0 || entry.getSize() > MAX_FILE || (total += entry.getSize()) > MAX_EXPANDED) throw new IOException();
        try (InputStream input = jar.getInputStream(entry)) { consume(input, null, entry.getSize(), started); }
        if (entry.isDirectory() || excluded) continue;
        CodeSigner[] signers = entry.getCodeSigners();
        if (signers == null || signers.length != 1) throw new GeneralSecurityException();
        var chain = signers[0].getSignerCertPath().getCertificates();
        if (chain.isEmpty() || chain.size() > 16 || !(chain.get(0) instanceof X509Certificate)) throw new GeneralSecurityException();
        String actual = fingerprint((X509Certificate)chain.get(0));
        if (fingerprint != null && !fingerprint.equals(actual)) throw new GeneralSecurityException();
        fingerprint = actual;
        payloads++;
        config |= entry.getName().equals("BundleConfig.pb");
        manifest |= entry.getName().equals("base/manifest/AndroidManifest.xml");
      }
      if (!config || !manifest || payloads < 2 || fingerprint == null) throw new GeneralSecurityException();
      return fingerprint;
    }
  }
  public static void main(String[] args) {
    char[] storePassword = null, keyPassword = null;
    PrintStream report = System.out;
    System.setOut(new PrintStream(OutputStream.nullOutputStream()));
    System.setErr(new PrintStream(OutputStream.nullOutputStream()));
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
        String algorithm = switch (key.getAlgorithm()) {
          case "RSA" -> "SHA256withRSA";
          case "EC" -> "SHA256withECDSA";
          default -> throw new GeneralSecurityException();
        };
        java.security.cert.Certificate[] chain = store.getCertificateChain(args[4]);
        if (chain == null || chain.length == 0 || chain.length > 16) throw new GeneralSecurityException();
        for (java.security.cert.Certificate item : chain) if (!(item instanceof X509Certificate)) throw new GeneralSecurityException();
        certificate = fingerprint((X509Certificate)chain[0]);
        Path output = Path.of(args[2]);
        Path unsigned = output.resolveSibling(output.getFileName().toString() + ".unsigned-input");
        JarSigner signer = new JarSigner.Builder(new KeyStore.PrivateKeyEntry((PrivateKey)key, chain))
            .digestAlgorithm("SHA-256").signatureAlgorithm(algorithm).signerName("SPALE").build();
        try (FileChannel held = unsignedCopy(Path.of(args[1]), unsigned);
             ZipFile input = new ZipFile(unsigned.toFile());
             FileChannel result = FileChannel.open(output, StandardOpenOption.READ, StandardOpenOption.WRITE, StandardOpenOption.TRUNCATE_EXISTING,
                 ExtendedOpenOption.NOSHARE_WRITE, ExtendedOpenOption.NOSHARE_DELETE)) {
          signer.sign(input, keepOpen(result));
          result.force(true);
          if (!verify(output).equals(certificate)) throw new GeneralSecurityException();
        }
      } else if (args.length == 2 && args[0].equals("verify")) {
        certificate = verify(Path.of(args[1]));
      } else throw new IllegalArgumentException();
      report.println("SPALE_AAB_CERT_SHA256:" + certificate);
    } catch (Throwable ignored) {
      exitCode = 2;
    } finally {
      if (storePassword != null) Arrays.fill(storePassword, '\0');
      if (keyPassword != null) Arrays.fill(keyPassword, '\0');
    }
    if (exitCode != 0) System.exit(exitCode);
  }
}
